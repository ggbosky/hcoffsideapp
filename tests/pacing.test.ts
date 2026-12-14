import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { EpisodeScript } from "../src/domain";
import { analyzePacing, autoSplitEpisode, episodeTimeline, estimateSpeechSec, splitText, type PacingReport } from "../src/pacing";
import { createTestApp } from "./helpers";

const LONG =
  "Poslouchejte mě dobře, protože tohle řeknu jenom jednou a pak už se k tomu nebudu vracet, " +
  "rolba Božena je starší než polovina týmu, led je jako tankodrom, sponzoři volají každý den, " +
  "kasa je prázdná jako šatna po prohraném zápase a jestli si někdo myslí, že to vyřeší drát a lepicí páska, " +
  "tak ať si vezme koště a jde na led sám, protože já už opravdu nevím, co bych měl udělat jinak.";

/** Díl ze šablony (ep-001) + nastavení kontroly tempa z aplikace. */
async function setup() {
  const t = await createTestApp();
  await t.app.closeRoundAndGenerate();
  const episode = await t.app.getEpisode("ep-001");
  const [characters, world] = await Promise.all([t.app.getCharacters(), t.app.ctx.repo.getWorld()]);
  const analyze = (ep: EpisodeScript): PacingReport =>
    analyzePacing({ episode: ep, characters, world, config: t.app.config.production.pacing, audio: t.app.config.audio, now: "2026-12-10T12:00:00.000Z" });
  return { ...t, episode, characters, world, analyze };
}

/** Do prvního dialogového záběru vloží dlouhý monolog jedné postavy (6 replik, jedna extrémně dlouhá). */
function withMonologue(ep: EpisodeScript): EpisodeScript {
  const copy = structuredClone(ep);
  const shot = copy.scenes.flatMap((s) => s.shots).find((s) => s.dialogue.length > 0)!;
  const who = shot.dialogue[0]!.characterId;
  shot.dialogue = [
    { characterId: who, text: LONG, emotion: "angry", delivery: "rozčileně" },
    ...Array.from({ length: 5 }, (_, i) => ({ characterId: who, text: `A ještě jedna věc číslo ${i + 1}: tohle se v klubu dít nemůže, rozumíte?`, emotion: "angry", delivery: "" })),
  ];
  return copy;
}

describe("kontrola tempa a délky (Pacing & Length Guard)", () => {
  it("díl ze šablony má vždy aspoň 8 minut (cíl 9 min) a projde kontrolou", async () => {
    const { app, episode, dir } = await setup();
    // souhrn kontroly je v dílu hned po vygenerování scénáře
    expect(episode.pacing).toMatchObject({ status: "pass", measured: false, targetSec: 540 });
    const report = await app.checkPacing("ep-001");
    expect(report.status).toBe("pass");
    expect(report.score).toBeGreaterThanOrEqual(90);
    expect(report.stats.totalSec).toBeGreaterThanOrEqual(480); // pevné minimum
    expect(report.stats.totalSec).toBeLessThan(540 * 1.15);
    expect(report.stats.scenes).toBeGreaterThanOrEqual(app.config.production.pacing.minScenes);
    expect(report.stats.longestStaticSec).toBeLessThanOrEqual(app.config.production.pacing.maxStaticSec);
    expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
    for (const f of ["pacing-report.json", "pacing-report.md"]) expect(existsSync(path.join(dir, "output", "episodes", "ep-001", f)), f).toBe(true);
  });

  it("pevné minimum 8 minut: díl v toleranci cíle, ale kratší než minSec, neprojde", async () => {
    const { episode, characters, world, app } = await setup();
    const cfg = { ...app.config.production.pacing, targetSec: 540, tolerance: 0.25, minSec: 480 };
    const analyze = (ep: EpisodeScript) => analyzePacing({ episode: ep, characters, world, config: cfg, audio: app.config.audio, now: "2026-12-10T12:00:00.000Z" });
    expect(analyze(episode).issues.filter((i) => i.code === "too_short")).toEqual([]);
    // Ubere scény, dokud díl nespadne pod 8 minut (ale zůstane v toleranci ±25 % od 9 minut).
    const short = structuredClone(episode);
    const total = (ep: EpisodeScript) => episodeTimeline(ep, { charsPerSecond: cfg.charsPerSecond, audio: app.config.audio, characters, world }).total;
    while (total(short) >= 480) short.scenes.splice(1, 1);
    const r = analyze(short);
    expect(r.stats.totalSec).toBeGreaterThan(540 * 0.75);
    expect(r.status).toBe("fail");
    expect(r.issues.find((i) => i.code === "too_short")).toMatchObject({ severity: "error" });
    expect(r.issues.find((i) => i.code === "too_short")!.message).toMatch(/minimum/);
  });

  it("odhalí krátký díl, dlouhé repliky bez střihu, monolog a málo scén", async () => {
    const { episode, analyze } = await setup();
    const bad = withMonologue({ ...structuredClone(episode), scenes: episode.scenes.slice(0, 2) });
    const r = analyze(bad);
    expect(r.status).toBe("fail");
    const codes = new Set(r.issues.map((i) => i.code));
    for (const c of ["too_short", "line_too_long", "monologue", "few_scenes"] as const) expect(codes, c).toContain(c);
    expect(r.issues.find((i) => i.code === "too_short")!.severity).toBe("error");
    expect(r.issues.find((i) => i.code === "line_too_long")).toMatchObject({ autoFixable: true, sceneNumber: 1 });
    expect(r.score).toBeLessThan(60);
    // dlouhý díl: opak
    const long = { ...structuredClone(episode), scenes: [...episode.scenes, ...structuredClone(episode.scenes)].map((s, i) => ({ ...s, sceneNumber: i + 1 })) };
    expect(analyze(long).issues.map((i) => i.code)).toContain("too_long");
  });

  it("statický úsek: záběr bez střihu, mluvčího i akce", async () => {
    const { episode, analyze } = await setup();
    const ep = structuredClone(episode);
    const shot = ep.scenes[1]!.shots[0]!;
    shot.dialogue = [];
    shot.action = "";
    shot.durationSec = 40;
    const r = analyze(ep);
    const codes = r.issues.map((i) => i.code);
    expect(codes).toContain("static_stretch");
    expect(codes).toContain("thin_action");
  });

  it("splitText dělí po větách a čárkách, nic neztratí", () => {
    const parts = splitText(LONG, 90);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(90);
    expect(parts.join(" ").replace(/\s+/g, " ")).toBe(LONG.replace(/\s+/g, " "));
  });

  it("automatické dělení: kratší záběry se změnou výrazu a pozice, text zůstane celý", async () => {
    const { app, episode, characters, analyze } = await setup();
    const bad = withMonologue(episode);
    const before = analyze(bad);
    const cfg = app.config.production.pacing;
    const r = autoSplitEpisode(bad, { config: cfg, audio: app.config.audio, characters });
    expect(r.splitLines).toBeGreaterThan(0);
    expect(r.addedShots).toBeGreaterThan(0);
    expect(r.changes.length).toBeGreaterThan(0);

    // žádná replika ani záběr nepřesahují limity dělení
    // (délka repliky podle tempa řeči konkrétní postavy – stejně jako při dělení i namlouvání)
    const cps = cfg.charsPerSecond;
    const speed = (id: string) => characters.find((c) => c.id === id)?.voice.speed ?? 1;
    for (const s of r.episode.scenes) {
      s.shots.forEach((sh, i) => expect(sh.shotNumber).toBe(i + 1)); // přečíslováno
      for (const sh of s.shots)
        for (const l of sh.dialogue) expect(estimateSpeechSec(l.text, cps, speed(l.characterId))).toBeLessThanOrEqual(cfg.autoSplit.maxLineSec + 0.5);
    }

    // text scény je zachovaný (jen rozdělený)
    const text = (ep: EpisodeScript) => ep.scenes[0]!.shots.flatMap((sh) => sh.dialogue.map((l) => l.text)).join(" ").replace(/\s+/g, " ");
    expect(text(r.episode)).toBe(text(bad));

    // obraz žije: sousední kusy rozděleného záběru se liší typem záběru nebo pořadím postav,
    // posluchači mají reakci (výraz) a záběr nese poznámku o střihu
    const pieces = r.episode.scenes[0]!.shots.filter((sh) => /kontrola tempa/i.test(sh.visualNotes));
    expect(pieces.length).toBeGreaterThan(1);
    for (let i = 1; i < pieces.length; i++) {
      const a = pieces[i - 1]!;
      const b = pieces[i]!;
      expect(a.shotType !== b.shotType || a.characters.join() !== b.characters.join()).toBe(true);
    }
    if (pieces[0]!.characters.length > 1) expect(pieces.some((p) => p.emotions.length > 0)).toBe(true);

    const after = analyze(r.episode);
    expect(after.score).toBeGreaterThan(before.score);
    expect(after.issues.filter((i) => i.code === "line_too_long")).toEqual([]);

    // díl s audiem se automaticky nedělí (časová osa by nesouhlasila)
    const withAudio = { ...bad, audio: { provider: "mock" } as unknown as EpisodeScript["audio"] };
    expect(autoSplitEpisode(withAudio, { config: cfg, audio: app.config.audio, characters }).splitLines).toBe(0);
  });

  it("enforce=block zastaví namlouvání; pacing --fix díl opraví a produkce projde", async () => {
    const { app, episode } = await setup();
    app.config.production.pacing.enforce = "block";
    // repliky nad 3× limit = chyba
    await app.ctx.repo.commit({ episodes: [withMonologue(episode)] });
    await expect(app.generateEpisodeAudio("ep-001")).rejects.toMatchObject({ code: "pacing_failed", status: 422 });
    expect((await app.getEpisode("ep-001")).audio).toBeNull();

    const fix = await app.fixPacing("ep-001");
    expect(fix.resetProduction).toBe(false);
    expect(fix.after.score).toBeGreaterThan(fix.before.score);
    expect(fix.episode.pacing!.autoSplit!.lines).toBeGreaterThan(0);
    const ep = await app.generateEpisodeAudio("ep-001");
    expect(ep.audio).not.toBeNull();
    // po namluvení je souhrn ze změřených časů
    expect(ep.pacing).toMatchObject({ measured: true });
    expect((await app.readPacingReport("ep-001"))!.measured).toBe(true);
  });

  it("--fix u dílu s audiem zahodí audio (nová časová osa)", async () => {
    const { app, episode } = await setup();
    await app.ctx.repo.commit({ episodes: [withMonologue(episode)] });
    await app.generateEpisodeAudio("ep-001"); // enforce=warn → projde s varováním
    const fix = await app.fixPacing("ep-001");
    expect(fix.resetProduction).toBe(true);
    const ep = await app.getEpisode("ep-001");
    expect(ep.audio).toBeNull();
    expect(ep.scenes[0]!.startTimeSeconds).toBeUndefined();
    expect(ep.production.status).toBe("script_only");
  });

  it("odhad délky sedí na změřené audio (±10 %)", async () => {
    const { app, episode, characters, world } = await setup();
    const estimate = episodeTimeline(episode, { charsPerSecond: app.config.production.pacing.charsPerSecond, audio: app.config.audio, characters, world }).total;
    const measured = (await app.generateEpisodeAudio("ep-001")).audio!.totalDurationSeconds;
    expect(Math.abs(estimate - measured) / measured).toBeLessThan(0.1);
  });
});
