import { readFile } from "node:fs/promises";
import path from "node:path";
import { AudioManifestSchema } from "../audio/manifest";
import type { EpisodeScript, ProductionStep } from "../domain";
import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import type { AudioResult, ProductionContext, ProductionProviders } from "../integrations";

export const episodeOutputDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId);

/**
 * Postprodukce dílu: audio (hotové ze zvukového studia) → obraz → render → publikace.
 * Obraz, render a publikace jsou zatím stuby zapisující manifesty do OUTPUT_DIR/episodes/<id>/.
 */
export async function produceEpisode(ctx: ServiceContext, providers: ProductionProviders, episodeId: string): Promise<EpisodeScript> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.audio) throw conflict(`Díl ${episodeId} ještě nemá audio – nejdřív ho vygeneruj.`, "audio_missing");

  const pctx: ProductionContext = {
    episode,
    world: await ctx.repo.getWorld(),
    characters: await ctx.repo.getCharacters(),
    outputDir: episodeOutputDir(ctx.config.outputDir, episode.id),
    now: nowIso(ctx),
  };
  const audioStep = episode.production.steps.find((s) => s.stage === "audio");
  const steps: ProductionStep[] = audioStep ? [audioStep] : [];
  const record = (stage: ProductionStep["stage"], provider: string, r: { status: ProductionStep["status"]; outputRef: string | null; note: string }) =>
    steps.push({ stage, provider, status: r.status, outputRef: r.outputRef, note: r.note, at: nowIso(ctx) });

  let status: EpisodeScript["production"]["status"] = "prepared";
  let stage: ProductionStep["stage"] = "visual";
  try {
    const manifestFile = path.join(ctx.config.outputDir, episode.audio.manifestPath);
    const audio: AudioResult = {
      status: "done",
      outputRef: episode.audio.manifestPath,
      note: "audio-manifest.json",
      manifest: AudioManifestSchema.parse(JSON.parse(await readFile(manifestFile, "utf8"))),
    };
    const visual = await providers.visual.generateShots(pctx);
    record("visual", providers.visual.name, visual);
    stage = "render";
    const render = await providers.renderer.render(pctx, audio, visual);
    record("render", providers.renderer.name, render);
    stage = "publish";
    const published = await providers.publisher.publish(pctx, render);
    record("publish", providers.publisher.name, published);
    if (published.status === "done") status = "published";
    else if (render.status === "done") status = "produced";
  } catch (err) {
    status = "failed";
    steps.push({ stage, provider: "?", status: "failed", outputRef: null, note: (err as Error).message, at: nowIso(ctx) });
  }

  const updated: EpisodeScript = { ...episode, production: { status, steps } };
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
