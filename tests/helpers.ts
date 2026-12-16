import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SeriesApp } from "../src/app";
import { loadConfig, type AppConfig } from "../src/config";
import type { VoteOption, VotingRound, WorldState } from "../src/domain";
import type { TTSProvider } from "../src/audio";
import type { VideoRenderer } from "../src/renderer";
import type { VisualAssetProvider } from "../src/visual";
import type { EpisodePublisher } from "../src/publisher";
import { TemplateScriptGenerator, type ScriptGenerator } from "../src/script-generator";

export const SEED_DIR = path.resolve("data/seed");
export const T0 = Date.parse("2026-12-10T12:00:00.000Z");

/** Dočasné adresáře testů v tomto souboru – po jeho doběhnutí je smaže tests/setup.ts. */
export const tempDirs = new Set<string>();

/** Testovací instance nad dočasným adresářem, s ovladatelnými hodinami a offline generátorem. */
export async function createTestApp(
  opts: {
    generator?: ScriptGenerator;
    config?: Partial<AppConfig>;
    tts?: TTSProvider;
    assets?: () => VisualAssetProvider;
    renderer?: VideoRenderer;
    publisher?: (opts: { forceDryRun?: boolean }) => EpisodePublisher;
  } = {},
) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hc-offside-test-"));
  tempDirs.add(dir);
  const clock = { now: T0 };
  const base = loadConfig({ IMAGE_PROVIDER: "local" });
  const config: AppConfig = {
    ...base,
    dataDir: dir,
    seedDir: SEED_DIR,
    outputDir: path.join(dir, "output"),
    // Knihovna obrázků v dočasném adresáři a malé rozlišení → rychlý render, repozitář zůstane čistý.
    images: { ...base.images, assetsDir: path.join(dir, "assets") },
    visual: {
      ...base.visual,
      video: { ...base.visual.video, width: 320, height: 180, fps: 10, supersample: 1, preset: "ultrafast" },
      preview: { ...base.visual.preview, width: 192, height: 108, fps: 8, preset: "ultrafast", seconds: 4 },
      profiles: {
        "16:9": { ...base.visual.profiles["16:9"], width: 320, height: 180, previewWidth: 192, previewHeight: 108 },
        "9:16": { ...base.visual.profiles["9:16"], width: 180, height: 320, previewWidth: 108, previewHeight: 192 },
      },
      assets: { ...base.visual.assets, storyboardWidth: 160 },
    },
    // Testy běží vždy v dry-run režimu (nezávisle na .env) a s malým náhledovým obrázkem.
    publish: {
      ...base.publish,
      dryRun: true,
      settings: {
        ...base.publish.settings,
        thumbnail: { width: 320, height: 180 },
        // Svislé klipy 9:16 v malém rozlišení → rychlý střih v testech.
        clips: { ...base.publish.settings.clips, vertical: { ...base.publish.settings.clips.vertical, width: 180, height: 320 } },
      },
    },
    // Krátký denní díl je v config/production.json vypnutý (každý díl ≥ 8 min); testy formátů ho potřebují.
    production: {
      ...base.production,
      formats: { ...base.production.formats, daily_short: { ...base.production.formats.daily_short, enabled: true } },
    },
    ...opts.config,
  };
  const app = new SeriesApp({
    config,
    clock: () => new Date((clock.now += 1000)), // každé volání posune čas o 1 s
    generator: opts.generator ?? new TemplateScriptGenerator(),
    tts: opts.tts,
    assets: opts.assets,
    renderer: opts.renderer,
    publisher: opts.publisher,
  });
  await app.init();
  return { app, dir, clock };
}

export const SEED_ROUND = "round-ep001-seed";

export function option(id: string, cost: number, extra: Partial<VoteOption> = {}): VoteOption {
  return {
    id,
    label: `Plán ${id}`,
    description: "",
    cost,
    effects: { treasuryDelta: 0, setFlags: { [`plan_${id.toLowerCase()}`]: "splněn" }, unlockMilestoneIds: [] },
    fallback: {
      label: `Improvizace ${id}`,
      description: "",
      cost: 10,
      effects: { treasuryDelta: 0, setFlags: { [`plan_${id.toLowerCase()}`]: "improvizace" }, unlockMilestoneIds: [] },
    },
    ...extra,
  };
}

/** Malé kolo pro čisté unit testy (bez úložiště). */
export function makeRound(votes: [optionId: string, weight: number][], over: Partial<VotingRound> = {}): VotingRound {
  const at = new Date(T0).toISOString();
  return {
    id: "round-test",
    forEpisode: 1,
    question: "?",
    context: "",
    options: [option("A", 100), option("B", 0)],
    votes: votes.map(([optionId, weight], i) => ({ voterId: `v${i}`, sessionId: null, optionId, weight, boost: weight - 1, castAt: at })),
    contributions: [],
    rules: { quorumWeight: 3, tieBreak: "default", defaultOptionId: "B", maxBoostPerVote: 5 },
    status: "open",
    result: null,
    openedAt: at,
    closesAt: new Date(T0 + 48 * 3_600_000).toISOString(),
    episodeId: null,
    nextRoundId: null,
    ...over,
  };
}

export function withBalance(world: WorldState, balance: number): WorldState {
  return { ...world, treasury: { ...world.treasury, balance } };
}
