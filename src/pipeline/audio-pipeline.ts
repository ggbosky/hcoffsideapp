import path from "node:path";
import { findFfmpeg } from "../renderer/ffmpeg";
import { episodeFormat, type EpisodeScript, type ProductionStep } from "../domain";
import { targetSecForFormat } from "../production-config";
import { renderEpisodeAudio, formatTime, type AudioConfig, type TTSProvider } from "../audio";
import { notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { pacingSummary } from "../pacing";
import { analyzeEpisodePacing, assertPacing, writePacingReport } from "./pacing-pipeline";

export interface GenerateAudioOptions {
  onProgress?: (done: number, total: number) => void;
  /**
   * Obal pro zápis do úložiště (zámek aplikace). Samotná syntéza běží MIMO zámek –
   * namlouvání trvá dlouho a nesmí blokovat hlasování.
   */
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Jiné nastavení zvuku než z configu (vlastní nahrávka: prodloužené pauzy do minimální délky). */
  audioConfig?: AudioConfig;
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

  // Krok 6 – Pacing & Length Guard: kontrola scénáře PŘED namlouváním (report vždy, blokace dle nastavení).
  const pre = analyzeEpisodePacing(ctx, episode, characters, world);
  await writePacingReport(ctx.config.outputDir, pre);
  assertPacing(pre, ctx.config.production.pacing.enforce);

  try {
    const { episode: rendered } = await renderEpisodeAudio({
      episode,
      characters,
      world,
      provider: tts,
      config: opts.audioConfig ?? ctx.config.audio,
      outputRoot: ctx.config.outputDir,
      now: nowIso(ctx),
      targetSec: targetSecForFormat(ctx.config.production, world, episodeFormat(episode)),
      // Vlastní hudba ze složky assets/music (když tam něco je).
      music: { dir: path.join(ctx.config.images.assetsDir, "music"), ffmpegPath: (await findFfmpeg(ctx.config.render.ffmpegPath))?.path ?? null },
      onProgress: opts.onProgress,
    });
    const a = rendered.audio!;
    // Po namluvení: stejná kontrola nad změřenými časy.
    const post = analyzeEpisodePacing(ctx, rendered, characters, world);
    await writePacingReport(ctx.config.outputDir, post);
    rendered.pacing = pacingSummary(post, episode.pacing?.autoSplit ?? null);
    const step: ProductionStep = {
      stage: "audio",
      provider: tts.name,
      status: "done",
      outputRef: a.manifestPath,
      note: `${a.lines} replik${a.narration.length ? ` + ${a.narration.length}× vypravěč` : ""}, délka ${formatTime(a.totalDurationSeconds)} (cíl ${formatTime(a.targetDurationSeconds)})${a.silent ? ", tichý mock" : ""}; tempo ${post.score}/100 (${post.status}).`,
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
    pacing: rendered.pacing ?? fresh.pacing,
    video: null,
    production: { status: "prepared", steps: [step] },
  };
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
