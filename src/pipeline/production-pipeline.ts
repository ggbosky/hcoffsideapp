import path from "node:path";
import type { EpisodeScript, ProductionStep } from "../domain";
import { notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import type { ProductionContext, ProductionProviders } from "../integrations";

/**
 * Postprodukce dílu: audio → obraz → render → publikace.
 * V MVP běží stuby, které jen zapisují manifesty do OUTPUT_DIR/<episodeId>/.
 */
export async function produceEpisode(
  ctx: ServiceContext,
  providers: ProductionProviders,
  episodeId: string,
): Promise<EpisodeScript> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);

  const pctx: ProductionContext = {
    episode,
    world: await ctx.repo.getWorld(),
    characters: await ctx.repo.getCharacters(),
    outputDir: path.join(ctx.config.outputDir, episode.id),
    now: nowIso(ctx),
  };
  const steps: ProductionStep[] = [];
  const record = (stage: ProductionStep["stage"], provider: string, r: { status: ProductionStep["status"]; outputRef: string | null; note: string }) =>
    steps.push({ stage, provider, status: r.status, outputRef: r.outputRef, note: r.note, at: nowIso(ctx) });

  let status: EpisodeScript["production"]["status"] = "prepared";
  try {
    const audio = await providers.audio.synthesizeEpisode(pctx);
    record("audio", providers.audio.name, audio);
    const visual = await providers.visual.generateShots(pctx);
    record("visual", providers.visual.name, visual);
    const render = await providers.renderer.render(pctx, audio, visual);
    record("render", providers.renderer.name, render);
    const published = await providers.publisher.publish(pctx, render);
    record("publish", providers.publisher.name, published);
    if (published.status === "done") status = "published";
    else if (render.status === "done") status = "produced";
  } catch (err) {
    status = "failed";
    steps.push({
      stage: (["audio", "visual", "render", "publish"] as const)[steps.length] ?? "publish",
      provider: "?",
      status: "failed",
      outputRef: null,
      note: (err as Error).message,
      at: nowIso(ctx),
    });
  }

  const updated: EpisodeScript = { ...episode, production: { status, steps } };
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
