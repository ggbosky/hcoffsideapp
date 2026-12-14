import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  assetsForEpisode,
  canTransition,
  formatLocal,
  loadDistributionConfig,
  nextFreeSlot,
  platformBlockers,
  platformTexts,
  readDistribution,
  type DistributionConfig,
} from "../src/distribution";
import type { EpisodeScript } from "../src/domain";
import { findFfmpeg, probeMp4 } from "../src/renderer";
import { createTestApp, SEED_ROUND } from "./helpers";

const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");
const e2e = ffmpeg ? it : it.skip;

const cfg: DistributionConfig = loadDistributionConfig(path.resolve("config/distribution.json"));
const TZ = "Europe/Prague";

describe("publikační kalendář – časové sloty", () => {
  const sched = { timezone: TZ, leadMinutes: 30, horizonDays: 14 };
  const shorts = { slots: ["17:00", "12:00"], weekdays: [0, 1, 2, 3, 4, 5, 6], offsetMinutes: 0 };

  it("nejbližší slot v místním čase (zima CET = UTC+1), obsazený slot se přeskočí", () => {
    const now = "2026-12-14T10:00:00.000Z"; // po 11:00 v Praze
    expect(nextFreeSlot(sched, shorts, [], now)).toBe("2026-12-14T11:00:00.000Z"); // 12:00 Praha
    expect(nextFreeSlot(sched, shorts, ["2026-12-14T11:00:00.000Z"], now)).toBe("2026-12-14T16:00:00.000Z"); // 17:00
    // Předstih 30 min: v 11:45 už se na 12:00 nestihne.
    expect(nextFreeSlot(sched, shorts, [], "2026-12-14T10:45:00.000Z")).toBe("2026-12-14T16:00:00.000Z");
    // Po posledním slotu dne → další den.
    expect(nextFreeSlot(sched, shorts, [], "2026-12-14T16:45:00.000Z")).toBe("2026-12-15T11:00:00.000Z");
    expect(formatLocal(TZ, "2026-12-14T16:00:00.000Z")).toBe("po 14. 12. 17:00");
  });

  it("letní čas (CEST = UTC+2), povolené dny v týdnu, posun a horizont", () => {
    expect(nextFreeSlot(sched, shorts, [], "2026-07-01T05:00:00.000Z")).toBe("2026-07-01T10:00:00.000Z");
    // jen v sobotu (14. 12. 2026 je pondělí) a o 15 min později
    expect(nextFreeSlot(sched, { ...shorts, weekdays: [6], offsetMinutes: 15 }, [], "2026-12-14T10:00:00.000Z")).toBe("2026-12-19T11:15:00.000Z");
    // přechod na letní čas (29. 3. 2026): 12:00 místního času = 10:00 UTC
    expect(nextFreeSlot(sched, { ...shorts, slots: ["12:00"] }, [], "2026-03-28T12:00:00.000Z")).toBe("2026-03-29T10:00:00.000Z");
    expect(nextFreeSlot({ ...sched, horizonDays: 2 }, { ...shorts, weekdays: [6] }, [], "2026-12-14T10:00:00.000Z")).toBeNull();
  });

  it("přechody stavů: zveřejněné je konečné, vynechané jde jen vrátit", () => {
    expect(canTransition("prepared", "scheduled")).toBe(true);
    expect(canTransition("prepared", "published")).toBe(true);
    expect(canTransition("scheduled", "prepared")).toBe(true);
    expect(canTransition("skipped", "prepared")).toBe(true);
    expect(canTransition("skipped", "scheduled")).toBe(false);
    for (const to of ["prepared", "scheduled", "skipped", "published"] as const) expect(canTransition("published", to)).toBe(false);
  });
});

/** Minimální díl pro čisté funkce (texty, výstupy). */
function fakeEpisode(over: Partial<EpisodeScript> = {}): EpisodeScript {
  return {
    id: "ep-007",
    episodeNumber: 7,
    title: "Rolba na útěku",
    logline: "Rolba ujede z haly a celý klub ji honí po vesnici.",
    synopsis: "Krátký denní díl. Komunita rozhodla: Opravit rolbu. Na konci nové dilema: kdo ji bude řídit.",
    format: "daily_short",
    recap: [],
    basedOn: {
      roundId: "r",
      question: "Opravit rolbu?",
      winningOptionId: "A",
      winningLabel: "Opravit rolbu",
      resolutionMethod: "majority",
      outcome: "funded",
      appliedLabel: "Opravit rolbu",
      appliedDescription: "Rolba jede.",
    },
    nextVote: {
      question: "Kdo bude řídit rolbu?",
      context: "Rolbu někdo musí řídit.",
      options: [
        { id: "A", label: "Haluška" },
        { id: "B", label: "Bohouš" },
      ],
    },
    video: null,
    ...over,
  } as unknown as EpisodeScript;
}

/** Rozměry video stopy MP4. */
async function dims(file: string) {
  const info = await probeMp4(file);
  const v = info.tracks.find((t) => t.handler === "vide")!;
  return { width: v.width, height: v.height, durationSeconds: info.durationSeconds };
}

const render = (p: string, durationSeconds: number, width: number, height: number) => ({ path: p, durationSeconds, width, height }) as never;

describe("publikační kalendář – texty pro platformy", () => {
  const base = { world: { series: { title: "HC Offside" } } as never, cta: cfg.cta, voteUrl: "https://hc.example/hlasuj", chapters: ["0:00 Úvod", "1:10 Rolba"] };

  it("krátké video: háček + volba A/B + hashtagy, bez dlouhého popisu; TikTok bez názvu", () => {
    const t = platformTexts({ ...base, episode: fakeEpisode(), platformId: "tiktok", platform: cfg.platforms.tiktok!, asset: "daily_short" });
    expect(t.title).toBeNull();
    expect(t.hook).toContain("Fanoušci rozhodli: Opravit rolbu");
    expect(t.cta).toContain("A) Haluška nebo B) Bohouš");
    expect(t.cta).toContain("https://hc.example/hlasuj");
    expect(t.caption).not.toContain("Komunita rozhodla"); // žádná synopse
    expect(t.caption).not.toContain("0:00"); // žádné kapitoly
    expect(t.hashtags).toEqual(cfg.platforms.tiktok!.hashtags.slice(0, cfg.platforms.tiktok!.maxHashtags));
    expect(t.warnings).toEqual([]);
  });

  it("hlavní díl: název s číslem dílu, synopse, rekapitulace, kapitoly, výzva k hlasování, připnutý komentář", () => {
    const ep = fakeEpisode({ format: "full_episode", synopsis: "Celý příběh dílu.", recap: [{ episode: 6, title: "Rolba v příkopu", summary: "Rolba skončila v příkopu.", format: "daily_short" }] });
    const t = platformTexts({ ...base, episode: ep, platformId: "youtube", platform: cfg.platforms.youtube!, asset: "full_episode" });
    expect(t.title).toBe("Rolba na útěku | HC Offside – díl 7");
    expect(t.caption).toContain("Celý příběh dílu.");
    expect(t.caption).toContain("díl 6 – Rolba v příkopu");
    expect(t.caption).toContain("1:10 Rolba");
    expect(t.caption).toContain("Kdo bude řídit rolbu?");
    expect(t.firstComment).toContain("A – Haluška");
    // upoutávka odkazuje na hlavní díl
    const teaser = platformTexts({ ...base, episode: ep, platformId: "instagram_reels", platform: cfg.platforms.instagram_reels!, asset: "teaser" });
    expect(teaser.hook).toContain("Celý díl najdete na YouTube");
    expect(teaser.caption).not.toContain("Celý příběh dílu.");
  });

  it("limity platformy: zkrácený název i popisek (výzva k hlasování zůstane), chybějící odkaz → upozornění", () => {
    const platform = { ...cfg.platforms.youtube!, titleMax: 20, captionMax: 160 };
    const ep = fakeEpisode({ format: "full_episode", synopsis: "Dlouhý popis. ".repeat(40) });
    const t = platformTexts({ ...base, voteUrl: null, episode: ep, platformId: "youtube", platform, asset: "full_episode" });
    expect(t.title!.length).toBeLessThanOrEqual(20);
    expect(t.caption.length).toBeLessThanOrEqual(160);
    expect(t.caption).toContain("Kdo bude řídit rolbu?");
    expect(t.warnings.join(" ")).toMatch(/Název zkrácen/);
    expect(t.warnings.join(" ")).toMatch(/voteUrl/);
  });

  it("výstupy dílu: krátký díl = 1 výstup 9:16; hlavní díl = 16:9 + upoutávka 9:16 (klip, varianta, nebo chybí)", () => {
    expect(assetsForEpisode(fakeEpisode(), null).map((a) => [a.asset, a.aspect, a.blockers.length])).toEqual([["daily_short", "9:16", 1]]);
    const full = fakeEpisode({ format: "full_episode", video: { aspect: "16:9", full: render("episodes/ep-007/episode.mp4", 470, 1920, 1080), variants: [] } as never });
    const [main, teaser] = assetsForEpisode(full, null);
    expect(main).toMatchObject({ asset: "full_episode", aspect: "16:9", file: "episodes/ep-007/episode.mp4", blockers: [] });
    expect(teaser!.blockers[0]).toMatch(/svislá verze/);
    const withVariant = fakeEpisode({
      format: "full_episode",
      video: { aspect: "16:9", full: render("e.mp4", 470, 1920, 1080), variants: [{ aspect: "9:16", full: render("episodes/ep-007/episode-9x16.mp4", 470, 1080, 1920) }] } as never,
    });
    expect(assetsForEpisode(withVariant, null)[1]).toMatchObject({ asset: "teaser", file: "episodes/ep-007/episode-9x16.mp4", blockers: [] });
    const clips = { clips: [{ kind: "humor", durationSeconds: 30, files: { vertical: "c1.vertical.mp4" } }, { kind: "vote", durationSeconds: 40, files: { vertical: "c2.vertical.mp4" } }] } as never;
    expect(assetsForEpisode(withVariant, clips)[1]).toMatchObject({ file: "c2.vertical.mp4", durationSec: 40 });
    // Celý 8min díl na výšku je na Shorts moc dlouhý; 16:9 na TikTok nepatří.
    expect(platformBlockers(assetsForEpisode(withVariant, null)[1]!, cfg.platforms.youtube_shorts!).join(" ")).toMatch(/nejvýš 180 s/);
    expect(platformBlockers(main!, cfg.platforms.tiktok!).join(" ")).toMatch(/vyžaduje 9:16/);
  });
});

describe("publikační kalendář – aplikace", () => {
  it("krátký díl: výstupy pro Shorts/TikTok/Reels/Facebook/web, texty ve složce dílu, stavy a chyby", async () => {
    const { app } = await createTestApp();
    const { episode } = await app.closeRoundAndGenerate({ format: "daily_short" });
    const id = episode!.id;
    const entries = await app.planDistribution(id);
    expect(entries.map((e) => e.platform).sort()).toEqual(["facebook", "instagram_reels", "tiktok", "web", "youtube_shorts"]);
    expect(entries.every((e) => e.asset === "daily_short" && e.aspect === "9:16" && e.status === "prepared" && !e.ready)).toBe(true);

    const dir = path.join(app.config.outputDir, "episodes", id, "distribution");
    const tiktok = await readFile(path.join(dir, "tiktok-daily_short.txt"), "utf8");
    expect(tiktok).toContain("Hlasujte hned");
    const fb = JSON.parse(await readFile(path.join(dir, "facebook-daily_short.json"), "utf8"));
    expect(fb.caption).toContain("Krátký denní díl seriálu");
    expect(fb.caption).not.toMatch(/Krátký denní díl seriálu [^.]+\. Krátký denní díl\./);
    expect(existsSync(path.join(dir, "index.json"))).toBe(true);
    expect(await readFile(path.join(app.config.outputDir, "distribution-calendar.md"), "utf8")).toContain("| tiktok |");

    // Bez videa nejde naplánovat ani zveřejnit; vynechat a vrátit jde.
    await expect(app.scheduleDistribution(`${id}:tiktok:daily_short`)).rejects.toMatchObject({ code: "distribution_not_ready" });
    await expect(app.publishDistribution(`${id}:tiktok:daily_short`)).rejects.toMatchObject({ code: "distribution_not_ready" });
    expect((await app.skipDistribution(`${id}:web:daily_short`, { note: "web až v lednu" }))[0]).toMatchObject({ status: "skipped", note: "web až v lednu" });
    await expect(app.skipDistribution(`${id}:web:daily_short`)).rejects.toMatchObject({ code: "distribution_state" });
    // Nové plánování zachová stav.
    await app.planDistribution(id);
    expect((await app.listDistribution({ status: "skipped" })).entries.map((e) => e.id)).toEqual([`${id}:web:daily_short`]);
    expect((await app.unscheduleDistribution(`${id}:web:daily_short`))[0]!.status).toBe("prepared");
    await expect(app.scheduleDistribution("ep-999:tiktok:daily_short")).rejects.toMatchObject({ status: 404 });

    // Kalendář po resetu zmizí (patří k datům světa), soubor dat je validní.
    expect((await readDistribution(app.config.dataDir)).entries).toHaveLength(5);
    await app.reset({ force: true });
    expect((await app.listDistribution()).entries).toHaveLength(0);
  });

  it("hlavní díl: YouTube převezme stav publikace z pipeline (DRY_RUN), upoutávka čeká na svislou verzi", async () => {
    const { app } = await createTestApp();
    const { episode } = await app.closeRoundAndGenerate({ format: "full_episode" });
    const run = (await app.ctx.repo.listRuns()).find((r) => r.episodeNumber === episode!.episodeNumber)!;
    await app.ctx.repo.commit({
      runs: [{ ...run, publication: { publisher: "dry-run", dryRun: true, at: "2026-12-10T18:00:00.000Z", packageFingerprint: "x", url: null, externalId: null, receiptPath: null, note: "" } }],
    });
    const entries = await app.planDistribution(episode!.id);
    const yt = entries.find((e) => e.platform === "youtube")!;
    expect(yt).toMatchObject({ asset: "full_episode", aspect: "16:9", status: "published", dryRun: true, publishedAt: "2026-12-10T18:00:00.000Z" });
    const teasers = entries.filter((e) => e.asset === "teaser");
    expect(teasers.map((e) => e.platform).sort()).toEqual(["instagram_reels", "tiktok", "youtube_shorts"]);
    expect(teasers.every((e) => !e.ready && e.blockers.some((b) => b.includes("--format 9:16")))).toBe(true);
    await expect(app.publishDistribution(yt.id)).rejects.toMatchObject({ code: "distribution_state" });
  });

  e2e(
    "krátký díl 9:16 → varianta 16:9 → kalendář: naplánování do slotů, zveřejnění (DRY_RUN), automatické obnovení po renderu",
    async () => {
      const { app } = await createTestApp();
      await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "A" });
      const { episode } = await app.closeRoundAndGenerate({ format: "daily_short" });
      const id = episode!.id;
      const ep = await app.renderEpisodeVideo(id);
      expect(ep.video!.aspect).toBe("9:16");
      const main = await dims(path.join(app.config.outputDir, ep.video!.full!.path));
      expect([main.width, main.height]).toEqual([180, 320]);
      // Kalendář se po renderu obnovil sám (autoPlan) – výstupy jsou připravené.
      let view = await app.listDistribution({ episodeId: id });
      expect(view.entries).toHaveLength(5);
      expect(view.entries.every((e) => e.ready && e.file === ep.video!.full!.path)).toBe(true);

      const withVariant = await app.renderEpisodeVideo(id, { format: "16:9" });
      const variant = withVariant.video!.variants!.find((v) => v.aspect === "16:9")!;
      expect(variant.full!.path).toBe(`episodes/${id}/episode-16x9.mp4`);
      const v = await dims(path.join(app.config.outputDir, variant.full!.path));
      expect([v.width, v.height]).toEqual([320, 180]);
      expect(Math.abs(v.durationSeconds - main.durationSeconds)).toBeLessThan(0.5);
      expect(withVariant.video!.full!.path).toBe(ep.video!.full!.path); // hlavní video zůstává

      const scheduled = await app.scheduleDistribution(id);
      expect(scheduled).toHaveLength(5);
      const now = Date.parse(app.ctx.clock().toISOString());
      for (const e of scheduled) {
        expect(e.status).toBe("scheduled");
        expect(Date.parse(e.scheduledAt!)).toBeGreaterThan(now);
      }
      // Ruční čas a druhý výstup na stejnou platformu nedostane obsazený slot.
      const at = "2026-12-20T18:00:00+01:00";
      expect((await app.scheduleDistribution(`${id}:tiktok:daily_short`, { at }))[0]!.scheduledAt).toBe("2026-12-20T17:00:00.000Z");
      await expect(app.scheduleDistribution(`${id}:tiktok:daily_short`, { at: "zítra" })).rejects.toMatchObject({ code: "invalid_time" });
      const pub = await app.publishDistribution(`${id}:tiktok:daily_short`, { url: "https://www.tiktok.com/@hcoffside/video/1" });
      expect(pub[0]).toMatchObject({ status: "published", dryRun: true, url: "https://www.tiktok.com/@hcoffside/video/1" });
      view = await app.listDistribution({ episodeId: id });
      expect(view.counts).toMatchObject({ scheduled: 4, published: 1 });
      expect(view.entries[0]!.status).toBe("scheduled"); // naplánované první, podle času
      const md = await app.distributionMarkdown();
      expect(md).toContain("zveřejněno");
    },
    180_000,
  );
});
