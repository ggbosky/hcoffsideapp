import path from "node:path";
import type { EpisodeScript, ProductionStep } from "../domain";
import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import type { ProductionContext, ProductionProviders, RenderResult } from "../integrations";

export const episodeOutputDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId);

/**
 * Publikace hotového dílu (audio → video jsou hotové z předchozích kroků).
 * Publisher je zatím stub, který připraví balíček metadat (publish.json).
 */
export async function produceEpisode(ctx: ServiceContext, providers: ProductionProviders, episodeId: string): Promise<EpisodeScript> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.audio) throw conflict(`Díl ${episodeId} ještě nemá audio – nejdřív ho vygeneruj.`, "audio_missing");
  const full = episode.video?.full;
  if (!full) throw conflict(`Díl ${episodeId} ještě nemá vyrenderované video.`, "video_missing");

  const pctx: ProductionContext = {
    episode,
    world: await ctx.repo.getWorld(),
    characters: await ctx.repo.getCharacters(),
    outputDir: episodeOutputDir(ctx.config.outputDir, episode.id),
    now: nowIso(ctx),
  };
  const render: RenderResult = {
    status: "done",
    outputRef: full.path,
    note: "episode.mp4",
    videoFile: full.path,
    durationSec: full.durationSeconds,
  };
  const steps: ProductionStep[] = episode.production.steps.filter((s) => s.stage !== "publish");
  let status: EpisodeScript["production"]["status"] = "produced";
  try {
    const published = await providers.publisher.publish(pctx, render);
    // Cesty v datech dílu jsou relativní k OUTPUT_DIR (stejně jako audio a video).
    const ref = published.outputRef && path.isAbsolute(published.outputRef) ? path.relative(ctx.config.outputDir, published.outputRef).split(path.sep).join("/") : published.outputRef;
    steps.push({ stage: "publish", provider: providers.publisher.name, status: published.status, outputRef: ref, note: published.note, at: nowIso(ctx) });
    if (published.status === "done") status = "published";
  } catch (err) {
    status = "failed";
    steps.push({ stage: "publish", provider: providers.publisher.name, status: "failed", outputRef: null, note: (err as Error).message, at: nowIso(ctx) });
  }
  const updated: EpisodeScript = { ...episode, production: { status, steps } };
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
