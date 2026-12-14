import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { clipCaption, hookLines, planClips, type ClipPlan, type EpisodeClip } from "../src/clips";
import { findFfmpeg, probeMp4 } from "../src/renderer";
import { createTestApp } from "./helpers";

const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");
const e2e = ffmpeg ? it : it.skip;

function checkPlan(plan: ClipPlan, cfg: { minSec: number; maxSec: number; captionMaxChars: number; count: number }) {
  const clips = plan.clips;
  expect(clips).toHaveLength(cfg.count);
  expect(clips.map((c) => c.id)).toEqual(clips.map((_, i) => `clip-${String(i + 1).padStart(2, "0")}`));
  // chronologicky a bez překryvu
  for (let i = 1; i < clips.length; i++) expect(clips[i]!.startTimeSeconds).toBeGreaterThanOrEqual(clips[i - 1]!.endTimeSeconds - 0.001);
  for (const c of clips) {
    expect(c.durationSeconds).toBeGreaterThanOrEqual(cfg.minSec - 0.01);
    expect(c.durationSeconds).toBeLessThanOrEqual(cfg.maxSec + 0.01);
    expect(c.endTimeSeconds).toBeCloseTo(c.startTimeSeconds + c.durationSeconds, 2);
    expect(c.endTimeSeconds).toBeLessThanOrEqual(plan.totalSec + 0.01);
    expect(c.hook.length).toBeLessThanOrEqual(42);
    expect(c.caption.length).toBeLessThanOrEqual(cfg.captionMaxChars);
    expect(c.title.length).toBeLessThanOrEqual(100);
    expect(c.hashtags).toContain("#HCOffside");
    expect(c.reasons.length).toBeGreaterThan(0);
    // titulky klipu jsou relativní k jeho začátku
    expect(c.subtitles.length).toBeGreaterThan(0);
    for (const s of c.subtitles) {
      expect(s.start).toBeGreaterThanOrEqual(0);
      expect(s.end).toBeLessThanOrEqual(c.durationSeconds + 0.01);
      expect(s.end).toBeGreaterThan(s.start);
    }
  }
}

describe("krátké klipy a upoutávky (clips)", () => {
  it("výběr bez videa (odhad časů): humor, zvrat a hlasovací výzva na konci dílu", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const cfg = app.config.publish.settings.clips;
    const plan = await app.planClips("ep-002");
    expect(plan.measured).toBe(false);
    checkPlan(plan, cfg);
    expect(new Set(plan.clips.map((c) => c.kind))).toEqual(new Set(["humor", "twist", "vote"]));

    const ep = await app.getEpisode("ep-002");
    const vote = plan.clips.find((c) => c.kind === "vote")!;
    // výzva končí s koncem dílu a nese otázku i možnosti dalšího hlasování
    expect(vote.endTimeSeconds).toBeCloseTo(plan.totalSec, 1);
    expect(vote.caption).toContain(ep.nextVote.question.slice(0, 30));
    for (const o of ep.nextVote.options) expect(vote.caption).toContain(`${o.id})`);
    expect(vote.subtitles.at(-1)!.speaker).not.toBeNull(); // vypravěč (výzva k hlasování)

    // humor: citát z repliky, ten je i v titulcích klipu
    const humor = plan.clips.find((c) => c.kind === "humor")!;
    expect(humor.quote).not.toBeNull();
    expect(humor.subtitles.map((s) => s.text).join(" ")).toContain(humor.quote!.text.slice(0, 20));
    // různé scény (pokud to délka dovolí)
    expect(new Set(plan.clips.map((c) => c.sceneNumber)).size).toBe(plan.clips.length);
  });

  it("po namluvení se výběr opírá o změřené časy; nastavení počtu a délek se dodrží", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    const ep = await app.generateEpisodeAudio("ep-002");
    const [characters, world] = await Promise.all([app.getCharacters(), app.ctx.repo.getWorld()]);
    const base = app.config.publish.settings.clips;
    const plan = await app.planClips("ep-002");
    expect(plan.measured).toBe(true);
    expect(plan.totalSec).toBeCloseTo(ep.audio!.totalDurationSeconds, 1);
    checkPlan(plan, base);

    // 2 klipy po 20–30 s
    const cfg2 = { ...base, count: 2, minSec: 20, maxSec: 30 };
    const plan2 = planClips({ episode: ep, characters, world, config: cfg2, timing: null });
    checkPlan(plan2, cfg2);
    // 0 = vypnuto
    expect(planClips({ episode: ep, characters, world, config: { ...base, count: 0 }, timing: null }).clips).toEqual([]);

    // bez videa: klipy se jen naplánují (titulky + popisky na disk), MP4 nevznikne
    await expect(app.generateClips("ep-002")).rejects.toMatchObject({ code: "video_missing" });
    void dir;
  });

  it("popisky podle druhu klipu a zalomení hooku pro 9:16", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const episode = await app.getEpisode("ep-002");
    const config = app.config.publish.settings.clips;
    const common = { episode, seriesTitle: "HC Offside", sceneSummary: "Mirek čte v hospodě komentáře fanoušků.", voteUrl: "https://example.org/hlasuj", config };
    const humor = clipCaption({ ...common, kind: "humor", quote: { speaker: "Mirek", text: "Ponožky jsou nehlasovatelné." } });
    expect(humor.title).toContain("Ponožky");
    expect(humor.hook).toBe("Ponožky jsou nehlasovatelné.");
    expect(humor.caption).toContain("HC Offside – díl 2");
    const vote = clipCaption({ ...common, kind: "vote", quote: null });
    expect(vote.title).toMatch(/^Hlasuj:/);
    expect(vote.caption).toContain("https://example.org/hlasuj");
    expect(clipCaption({ ...common, kind: "twist", quote: null }).title).toMatch(/^Zvrat:/);

    expect(hookLines("Rozhodni, co bude dál!")).toEqual(["Rozhodni, co bude dál!"]);
    const two = hookLines("Další píše, že příště chce hlasovat i o barvě ponožek");
    expect(two).toHaveLength(2);
    for (const l of two) expect(l.length).toBeLessThanOrEqual(26);
  });

  e2e("vyříznutí z episode.mp4: 16:9 + 9:16 se správnou délkou, titulky, popisky; podruhé se znovu nestříhá", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    await app.generateEpisodeAudio("ep-002");
    await app.renderEpisodeVideo("ep-002");
    const m = await app.generateClips("ep-002");
    expect(m.rendered).toBe(true);
    expect(m.clips).toHaveLength(app.config.publish.settings.clips.count);
    const out = path.join(dir, "output");
    const check = async (c: EpisodeClip) => {
      for (const f of [c.file, c.files.vertical, c.files.srt, c.files.vtt, c.files.caption]) expect(existsSync(path.join(out, f!)), f!).toBe(true);
      const h = await probeMp4(path.join(out, c.file!));
      const v = await probeMp4(path.join(out, c.files.vertical!));
      // délka sedí na plán (± 1 snímek / zaokrouhlení kodeku)
      expect(Math.abs(h.durationSeconds - c.durationSeconds)).toBeLessThan(0.35);
      expect(Math.abs(v.durationSeconds - c.durationSeconds)).toBeLessThan(0.35);
      const vt = v.tracks.find((t) => t.handler === "vide")!;
      expect(vt.height!).toBeGreaterThan(vt.width!); // svislý formát
      expect(v.tracks.some((t) => t.handler === "soun")).toBe(true);
      const srt = await readFile(path.join(out, c.files.srt!), "utf8");
      expect(srt).toMatch(/^1\r?\n00:00:/);
      expect(await readFile(path.join(out, c.files.caption!), "utf8")).toContain(c.caption);
    };
    for (const c of m.clips) await check(c);
    const manifest = JSON.parse(await readFile(path.join(out, "episodes", "ep-002", "clips", "clips.json"), "utf8"));
    expect(manifest.fingerprint).toBe(m.fingerprint);

    // stejný vstup → hotové klipy se použijí znovu
    const again = await app.generateClips("ep-002");
    expect(again.createdAt).toBe(m.createdAt);
    // balíček používá stejné klipy a odkazuje na ně
    const pkg = await app.preparePublication("ep-002");
    expect(pkg.clips.map((c) => c.file)).toEqual(m.clips.map((c) => c.file));
    expect((await app.readClips("ep-002"))!.createdAt).toBe(m.createdAt);
  });
});
