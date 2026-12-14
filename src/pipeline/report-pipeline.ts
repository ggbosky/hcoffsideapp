import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AudioManifestSchema, narrationTexts, type AudioManifest } from "../audio";
import { readClipsManifest } from "../clips";
import { episodeFormat } from "../domain";
import { targetSecForFormat } from "../production-config";
import { buildEpisodeReport, formatEpisodeReport, type EpisodeReport } from "../reporting";
import { notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { readPacingReport } from "./pacing-pipeline";
import { episodeOutputDir } from "./paths";

/*
 * Přehled běhu dílu (krok 6): OUTPUT_DIR/episodes/<id>/report.json + report.md.
 * Zapisuje se automaticky po přípravě balíčku a po publikaci; ručně CLI `report [id]`, GET /api/episodes/:id/report.
 */

export const episodeReportPath = (outputRoot: string, episodeId: string) => path.join(episodeOutputDir(outputRoot, episodeId), "report.json");

async function readAudioManifest(outputRoot: string, rel: string | undefined): Promise<AudioManifest | null> {
  if (!rel) return null;
  try {
    return AudioManifestSchema.parse(JSON.parse(await readFile(path.join(outputRoot, rel), "utf8")));
  } catch {
    return null;
  }
}

export async function buildReportForEpisode(ctx: ServiceContext, episodeId: string, opts: { ttsProvider: string }): Promise<EpisodeReport> {
  const { repo, config } = ctx;
  const episode = await repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  const [world, runs, rounds, audioManifest, pacing, clips] = await Promise.all([
    repo.getWorld(),
    repo.listRuns(),
    repo.listRounds(),
    readAudioManifest(config.outputDir, episode.audio?.manifestPath),
    readPacingReport(config.outputDir, episodeId),
    readClipsManifest(config.outputDir, episodeId),
  ]);
  const run = runs.find((r) => r.episodeNumber === episode.episodeNumber) ?? null;
  const targetSec = targetSecForFormat(config.production, world, episodeFormat(episode));
  const narration = Object.values(narrationTexts(episode, world, config.audio)).filter((t): t is string => typeof t === "string");
  return buildEpisodeReport(
    {
      episode,
      world,
      run,
      rounds,
      costs: config.production.costs,
      claudeModel: config.claude.model,
      ttsProvider: opts.ttsProvider,
      targetSec,
      audioManifest,
      pacing,
      clips,
      now: nowIso(ctx),
    },
    narration,
  );
}

export async function writeEpisodeReport(outputRoot: string, report: EpisodeReport): Promise<string> {
  const file = episodeReportPath(outputRoot, report.episodeId);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  await writeFile(file.replace(/\.json$/, ".md"), formatEpisodeReport(report));
  return file;
}

/** Sestaví a uloží report; vrací ho i s cestou. */
export async function generateEpisodeReport(ctx: ServiceContext, episodeId: string, opts: { ttsProvider: string }): Promise<{ report: EpisodeReport; path: string }> {
  const report = await buildReportForEpisode(ctx, episodeId, opts);
  return { report, path: await writeEpisodeReport(ctx.config.outputDir, report) };
}
