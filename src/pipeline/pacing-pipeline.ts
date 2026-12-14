import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { episodeFormat, type Character, type EpisodeScript, type WorldState } from "../domain";
import { pacingFor } from "../production-config";
import { analyzePacing, autoSplitEpisode, formatPacingReport, pacingSummary, type PacingReport } from "../pacing";
import { AppError, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { episodeOutputDir } from "./paths";

/*
 * Kontrola tempa v pipeline (krok 6):
 *  - po vygenerování scénáře: automatické dělení dlouhých replik/záběrů + souhrn do dílu,
 *  - před namluvením (krok audio): kontrola s reportem; při enforce=block a chybě krok selže,
 *  - po namluvení: kontrola nad změřenými časy (souhrn v dílu se aktualizuje),
 *  - ručně: CLI `pacing [id] [--fix]`, GET /api/episodes/:id/pacing, POST …/pacing/fix.
 */

export const pacingReportPath = (outputRoot: string, episodeId: string) => path.join(episodeOutputDir(outputRoot, episodeId), "pacing-report.json");

type PacingCtx = Pick<ServiceContext, "config" | "clock">;

export function analyzeEpisodePacing(ctx: PacingCtx, episode: EpisodeScript, characters: Character[], world: Pick<WorldState, "series">): PacingReport {
  return analyzePacing({ episode, characters, world, config: pacingFor(ctx.config.production, episodeFormat(episode)), audio: ctx.config.audio, now: nowIso(ctx) });
}

/**
 * Úprava čerstvého scénáře (čistá funkce nad dílem): auto-split dle nastavení + souhrn kontroly.
 * Volá se v transakci uzavření kola, takže uložený díl je už rozdělený.
 */
export function prepareScriptPacing(ctx: PacingCtx, episode: EpisodeScript, characters: Character[], world: Pick<WorldState, "series">): EpisodeScript {
  const cfg = pacingFor(ctx.config.production, episodeFormat(episode));
  let ep = episode;
  let autoSplit: { lines: number; shots: number } | null = null;
  if (cfg.autoSplit.enabled) {
    const r = autoSplitEpisode(episode, { config: cfg, audio: ctx.config.audio, characters });
    ep = r.episode;
    autoSplit = { lines: r.splitLines, shots: r.addedShots };
    if (r.splitLines || r.addedShots) {
      ep = { ...ep, qa: { warnings: [...ep.qa.warnings, `Kontrola tempa: rozděleno ${r.splitLines} replik, přidáno ${r.addedShots} záběrů.`] } };
    }
  }
  const report = analyzeEpisodePacing(ctx, ep, characters, world);
  // Odhad délky celého dílu (repliky, pauzy, vypravěč) – stejný jako v kontrole tempa a ve stopáži audia.
  return { ...ep, estimatedDurationSec: Math.round(report.stats.totalSec), pacing: pacingSummary(report, autoSplit) };
}

/** Uloží report (JSON + Markdown) do výstupního adresáře dílu. */
export async function writePacingReport(outputRoot: string, report: PacingReport): Promise<string> {
  const file = pacingReportPath(outputRoot, report.episodeId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(file.replace(/\.json$/, ".md"), formatPacingReport(report));
  return file;
}

export async function readPacingReport(outputRoot: string, episodeId: string): Promise<PacingReport | null> {
  try {
    return JSON.parse(await readFile(pacingReportPath(outputRoot, episodeId), "utf8")) as PacingReport;
  } catch {
    return null;
  }
}

/** Kontrola před namluvením: zapíše report; při enforce=block a chybě vyhodí 422 pacing_failed. */
export function assertPacing(report: PacingReport, enforce: "warn" | "block"): void {
  if (enforce !== "block" || report.status !== "fail") return;
  const errors = report.issues.filter((i) => i.severity === "error").map((i) => i.message);
  throw new AppError(
    `Kontrola tempa neprošla (skóre ${report.score}/100): ${errors.join(" ")} Oprav scénář nebo spusť \`npm run cli -- pacing ${report.episodeId} --fix\`.`,
    422,
    "pacing_failed",
  );
}

/** Kontrola tempa dílu (bez změn dílu), report se uloží. */
export async function checkEpisodePacing(ctx: ServiceContext, episodeId: string): Promise<PacingReport> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  const [characters, world] = await Promise.all([ctx.repo.getCharacters(), ctx.repo.getWorld()]);
  const report = analyzeEpisodePacing(ctx, episode, characters, world);
  await writePacingReport(ctx.config.outputDir, report);
  return report;
}

/** Zahodí audio a video (časová osa) – scénář se vrátí do stavu před namluvením. */
export function stripProduction(episode: EpisodeScript): EpisodeScript {
  return {
    ...episode,
    audio: null,
    video: null,
    production: { status: "script_only", steps: [] },
    scenes: episode.scenes.map(({ startTimeSeconds: _s, durationSeconds: _d, audioFilePath: _a, ...scene }) => ({
      ...scene,
      shots: scene.shots.map(({ startTimeSeconds: _ss, endTimeSeconds: _se, ...shot }) => ({
        ...shot,
        dialogue: shot.dialogue.map(({ audioFilePath: _la, startTimeSeconds: _ls, durationSeconds: _ld, ...line }) => line),
      })),
    })),
  };
}

export interface PacingFixResult {
  episode: EpisodeScript;
  before: PacingReport;
  after: PacingReport;
  changes: string[];
  /** true = díl měl audio/video, které se kvůli novým záběrům zahodilo. */
  resetProduction: boolean;
}

/**
 * „pacing --fix“: rozdělí dlouhé repliky a záběry. Pokud už díl měl audio/video, zahodí je
 * (nové záběry = nová časová osa) – další běh pipeline je vytvoří znovu.
 */
export async function fixEpisodePacing(ctx: ServiceContext, episodeId: string, runExclusive: <T>(fn: () => Promise<T>) => Promise<T> = (fn) => fn()): Promise<PacingFixResult> {
  return runExclusive(async () => {
    const episode = await ctx.repo.getEpisode(episodeId);
    if (!episode) throw notFound(`Díl ${episodeId}`);
    const [characters, world] = await Promise.all([ctx.repo.getCharacters(), ctx.repo.getWorld()]);
    const before = analyzeEpisodePacing(ctx, episode, characters, world);
    const resetProduction = Boolean(episode.audio || episode.video);
    const base = resetProduction ? stripProduction(episode) : episode;
    const cfg = pacingFor(ctx.config.production, episodeFormat(base));
    const split = autoSplitEpisode(base, { config: { ...cfg, autoSplit: { ...cfg.autoSplit, enabled: true } }, audio: ctx.config.audio, characters });
    const after = analyzeEpisodePacing(ctx, split.episode, characters, world);
    const changed = split.splitLines > 0 || split.addedShots > 0;
    // Nic k rozdělení → díl (i s audiem) zůstává, jak je.
    if (!changed) return { episode, before, after: before, changes: ["Nic k rozdělení – repliky i záběry jsou v limitu."], resetProduction: false };
    const updated: EpisodeScript = {
      ...split.episode,
      qa: { warnings: [...split.episode.qa.warnings, `Kontrola tempa (--fix): rozděleno ${split.splitLines} replik, přidáno ${split.addedShots} záběrů.`] },
      pacing: pacingSummary(after, { lines: split.splitLines, shots: split.addedShots }),
    };
    await ctx.repo.commit({ episodes: [updated] });
    await writePacingReport(ctx.config.outputDir, after);
    return { episode: updated, before, after, changes: split.changes, resetProduction };
  });
}
