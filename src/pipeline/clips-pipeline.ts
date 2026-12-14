import type { AppConfig } from "../config";
import { planClips, readClipsManifest, renderEpisodeClips, type ClipPlan, type ClipTimingOptions, type ClipsManifest } from "../clips";
import { clipsConfigFor } from "../publisher/package";
import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";

/** Odhad časů pro výběr klipů nad dílem bez audia – stejný jako kontrola tempa. */
export const clipTimingFor = (config: Pick<AppConfig, "production" | "audio">): ClipTimingOptions => ({
  charsPerSecond: config.production.pacing.charsPerSecond,
  audio: config.audio,
});

/** Výběr klipů (bez souborů) – náhled v dashboardu a CLI `clips --plan`. */
export async function planEpisodeClips(ctx: ServiceContext, episodeId: string): Promise<ClipPlan> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  const [world, characters] = await Promise.all([ctx.repo.getWorld(), ctx.repo.getCharacters()]);
  const settings = ctx.config.publish.settings;
  return planClips({ episode, characters, world, config: clipsConfigFor(settings.clips, episode), timing: clipTimingFor(ctx.config), voteUrl: settings.metadata.voteUrl });
}

/**
 * „Vyříznout klipy“: z episode.mp4 a časové osy scén 2–4 klipy (16:9 + 9:16), titulky SRT/VTT
 * a popisky do OUTPUT_DIR/episodes/<id>/clips/. Bez změny videa/nastavení vrátí hotové klipy.
 */
export async function generateEpisodeClips(ctx: ServiceContext, episodeId: string, opts: { force?: boolean } = {}): Promise<ClipsManifest> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.video?.full) throw conflict(`Díl ${episodeId} ještě nemá vyrenderované celé video (npm run cli -- video ${episodeId}).`, "video_missing");
  const world = await ctx.repo.getWorld();
  const plan = await planEpisodeClips(ctx, episodeId);
  return renderEpisodeClips({
    episode,
    plan,
    config: ctx.config.publish.settings.clips,
    outputRoot: ctx.config.outputDir,
    seriesTitle: world.series.title,
    now: nowIso(ctx),
    ffmpegPath: ctx.config.render.ffmpegPath,
    force: opts.force,
  });
}

export const readEpisodeClips = (ctx: ServiceContext, episodeId: string) => readClipsManifest(ctx.config.outputDir, episodeId);
