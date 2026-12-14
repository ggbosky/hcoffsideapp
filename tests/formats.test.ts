import { describe, expect, it } from "vitest";
import { recapSince } from "../src/pipeline/episode-pipeline";
import { assertFormatEnabled, defaultFormatFor, lengthRangeFor, loadProductionConfig, pacingFor } from "../src/production-config";
import { buildUserPrompt } from "../src/script-generator/prompt";
import { episodeFormat, type EpisodeScript } from "../src/domain";
import { createTestApp, SEED_ROUND } from "./helpers";
import path from "node:path";

const production = loadProductionConfig(path.resolve("config/production.json"));

describe("režimy dílů – konfigurace", () => {
  it("krátký denní díl 45–75 s (cíl 60 s, tolerance ±25 %), hlavní díl ~8 min", () => {
    const short = pacingFor(production, "daily_short");
    expect(short.targetSec).toBe(60);
    expect(short.tolerance).toBe(0.25);
    expect(short.maxLineSec).toBe(6);
    const world = { series: { targetEpisodeLengthSec: 480 } } as never;
    expect(lengthRangeFor(production, world, "daily_short")).toEqual({ targetSec: 60, minSec: 45, maxSec: 75 });
    expect(lengthRangeFor(production, world, "full_episode")).toEqual({ targetSec: 540, minSec: 480, maxSec: 720 });
    expect(pacingFor(production, "full_episode").minSec).toBe(480); // hlavní díl má vždy aspoň 8 minut
    expect(pacingFor(production, "daily_short").minSec).toBe(45); // krátký díl má vlastní minimum
    expect(production.formats.daily_short.aspect).toBe("9:16");
    expect(production.formats.full_episode.aspect).toBe("16:9");
  });

  it("krátký denní díl je ve výchozím nastavení vypnutý: každý díl je hlavní díl ≥ 8 min", () => {
    expect(production.formats.daily_short.enabled).toBe(false);
    expect(production.formats.full_episode.enabled).toBe(true);
    expect([1, 2, 5].map((n) => defaultFormatFor(production, n))).toEqual(["full_episode", "full_episode", "full_episode"]);
    expect(() => assertFormatEnabled(production, "daily_short")).toThrow(/vypnutý/);
    expect(() => assertFormatEnabled(production, "full_episode")).not.toThrow();
  });

  it("výchozí formát: pevný, nebo auto = každý N-tý díl hlavní", () => {
    expect(defaultFormatFor(production, 5)).toBe(production.formats.default === "auto" ? "daily_short" : production.formats.default);
    const auto = {
      formats: { ...production.formats, default: "auto" as const, fullEvery: 4, daily_short: { ...production.formats.daily_short, enabled: true } },
    };
    expect([1, 2, 3, 4, 5, 8].map((n) => defaultFormatFor(auto, n))).toEqual(["daily_short", "daily_short", "daily_short", "full_episode", "daily_short", "full_episode"]);
  });

  it("rekapitulace: krátké díly od posledního hlavního dílu (nejvýš N), shrnutí z kontinuity", () => {
    const ep = (n: number, format: "daily_short" | "full_episode", note?: string) =>
      ({ episodeNumber: n, title: `Díl ${n}`, logline: `logline ${n}`, continuityNotes: note ? [note] : [], format }) as Pick<EpisodeScript, "episodeNumber" | "title" | "logline" | "continuityNotes" | "format">;
    const eps = [ep(2, "daily_short"), ep(3, "full_episode"), ep(4, "daily_short", "Rolba ujela."), ep(5, "daily_short"), ep(6, "daily_short", "Ivan zůstal.")];
    expect(recapSince(eps, 6).map((r) => [r.episode, r.summary])).toEqual([
      [4, "Rolba ujela."],
      [5, "logline 5"],
      [6, "Ivan zůstal."],
    ]);
    expect(recapSince(eps, 2).map((r) => r.episode)).toEqual([5, 6]);
    expect(recapSince(eps, 0)).toEqual([]);
    expect(episodeFormat({})).toBe("full_episode"); // starší díly bez formátu = hlavní
  });
});

describe("režimy dílů – generátor a pipeline nad společným světem", () => {
  it("krátký díl → hlavní díl: sdílené číslování, kronika, kasa a rekapitulace bez rozporů", async () => {
    const { app } = await createTestApp();
    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "A", boost: 3 });

    const r1 = await app.closeRoundAndGenerate({ format: "daily_short" });
    const short = r1.episode!;
    expect(short.format).toBe("daily_short");
    expect(short.scenes.length).toBeLessThanOrEqual(production.formats.daily_short.maxScenes!);
    expect(short.estimatedDurationSec).toBeGreaterThanOrEqual(45);
    expect(short.estimatedDurationSec).toBeLessThanOrEqual(75);
    expect(short.recap ?? []).toEqual([]);
    // Jasná volba na konci: poslední scéna obsahuje otázku navazujícího hlasování.
    const lastScene = short.scenes.at(-1)!;
    expect(JSON.stringify(lastScene)).toContain("Hlasujte");
    // Kolo pro krátký díl trvá 24 h.
    expect(Date.parse(r1.nextRound.closesAt) - Date.parse(r1.nextRound.openedAt)).toBe(24 * 3_600_000);
    expect(short.pacing?.targetSec).toBe(60);

    const worldAfterShort = await app.ctx.repo.getWorld();
    const r2 = await app.closeRoundAndGenerate({ format: "daily_short" });
    const r3 = await app.closeRoundAndGenerate({ format: "full_episode" });
    const full = r3.episode!;
    expect([short.episodeNumber, r2.episode!.episodeNumber, full.episodeNumber]).toEqual([1, 2, 3]);
    expect(full.format).toBe("full_episode");
    expect(full.recap!.map((r) => r.episode)).toEqual([1, 2]);
    expect(full.estimatedDurationSec).toBeGreaterThan(300);
    // Navazuje na výsledek posledního krátkého dílu (stejné kolo, stejný svět).
    expect(full.basedOn.roundId).toBe(r2.nextRound.id);
    expect(r2.episode!.basedOn.roundId).toBe(r1.nextRound.id);

    const world = await app.ctx.repo.getWorld();
    expect(world.currentEpisode).toBe(3);
    expect(world.storyLog.slice(-3).map((s) => [s.episode, s.format])).toEqual([
      [1, "daily_short"],
      [2, "daily_short"],
      [3, "full_episode"],
    ]);
    expect(world.storyLog.length).toBe(worldAfterShort.storyLog.length + 2);

    // Vypravěč: krátký díl má krátký úvod a „Hlasujte hned“, hlavní díl připomene krátké díly.
    const a1 = await app.generateEpisodeAudio(short.id);
    const n1 = a1.audio!.narration;
    expect(n1.find((n) => n.kind === "intro")?.text).toContain("krátký díl");
    expect(n1.find((n) => n.kind === "outro")?.text).toContain("Hlasujte hned");
    const a3 = await app.generateEpisodeAudio(full.id);
    expect(a3.audio!.narration.find((n) => n.kind === "intro")?.text).toContain("Minule jste viděli");

    // Prompt pro Claude dostává pravidla formátu.
    const prompt = buildUserPrompt({
      episodeNumber: 4,
      world,
      characters: await app.getCharacters(),
      round: (await app.listRounds()).at(-1)!,
      evaluation: r3.evaluation,
      format: { kind: "daily_short", targetSec: 60, minSec: 45, maxSec: 75, maxScenes: 3 },
    } as never);
    expect(prompt).toMatch(/9:16/);
    expect(prompt).toMatch(/45–75|45-75/);
  });

  it("formáty pro UI/CLI: popisky, poměr stran, příští díl", async () => {
    const { app } = await createTestApp();
    const f = await app.formats();
    expect(f.choices.map((c) => [c.id, c.aspect])).toEqual([
      ["full_episode", "16:9"],
      ["daily_short", "9:16"],
    ]);
    expect(f.nextEpisode).toBe(1);
    expect((await app.snapshot()).formats.choices).toHaveLength(2);
  });
});
