import type { EpisodeScript, ProductionStep } from "../domain";
import { renderEpisodeAudio, formatTime, type TTSProvider } from "../audio";
import { notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";

export interface GenerateAudioOptions {
  onProgress?: (done: number, total: number) => void;
  /**
   * Obal pro zápis do úložiště (zámek aplikace). Samotná syntéza běží MIMO zámek –
   * namlouvání trvá dlouho a nesmí blokovat hlasování.
   */
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/**
 * Krok 3 – „Vygenerovat audio pro epizodu“:
 * namluví repliky (TTS provider), změří stopáž, spočítá časovou osu, zapíše audio-manifest.json
 * a uloží scénář doplněný o startTimeSeconds / durationSeconds / audioFilePath.
 */
export async function generateEpisodeAudio(
  ctx: ServiceContext,
  tts: TTSProvider,
  episodeId: string,
  opts: GenerateAudioOptions = {},
): Promise<EpisodeScript> {
  const exclusive = opts.runExclusive ?? ((fn) => fn());
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  const [characters, world] = await Promise.all([ctx.repo.getCharacters(), ctx.repo.getWorld()]);

  try {
    const { episode: rendered } = await renderEpisodeAudio({
      episode,
      characters,
      world,
      provider: tts,
      config: ctx.config.audio,
      outputRoot: ctx.config.outputDir,
      now: nowIso(ctx),
      onProgress: opts.onProgress,
    });
    const a = rendered.audio!;
    const step: ProductionStep = {
      stage: "audio",
      provider: tts.name,
      status: "done",
      outputRef: a.manifestPath,
      note: `${a.lines} replik${a.narration.length ? ` + ${a.narration.length}× vypravěč` : ""}, délka ${formatTime(a.totalDurationSeconds)} (cíl ${formatTime(a.targetDurationSeconds)})${a.silent ? ", tichý mock" : ""}.`,
      at: nowIso(ctx),
    };
    return await exclusive(() => saveAudio(ctx, episodeId, step, rendered));
  } catch (err) {
    const step: ProductionStep = { stage: "audio", provider: tts.name, status: "failed", outputRef: null, note: (err as Error).message, at: nowIso(ctx) };
    await exclusive(() => saveAudio(ctx, episodeId, step, null)).catch(() => undefined);
    throw err;
  }
}

/** Uloží výsledek do AKTUÁLNÍ verze dílu (mezitím mohla proběhnout jiná změna, např. postprodukce). */
async function saveAudio(ctx: ServiceContext, episodeId: string, step: ProductionStep, rendered: EpisodeScript | null) {
  const fresh = await ctx.repo.getEpisode(episodeId);
  if (!fresh) throw notFound(`Díl ${episodeId}`);
  if (!rendered) {
    const steps = [...fresh.production.steps.filter((s) => s.stage !== "audio"), step];
    const updated: EpisodeScript = { ...fresh, production: { ...fresh.production, steps } };
    await ctx.repo.commit({ episodes: [updated] });
    return updated;
  }
  // Nové audio = nová časová osa → dosavadní video a jeho kroky už neplatí.
  const updated: EpisodeScript = {
    ...fresh,
    scenes: rendered.scenes,
    audio: rendered.audio,
    video: null,
    production: { status: "prepared", steps: [step] },
  };
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
