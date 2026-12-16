import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { formatTime } from "../audio";
import { AudioManifestSchema } from "../audio/manifest";
import { voiceEnvelopeFromWav, type VoiceEnvelope } from "../visual/voice";
import { episodeFormat, primaryAspect, type AspectRatio, type EpisodeScript, type EpisodeVideo, type ProductionStep, type VideoRender, type VideoVariant } from "../domain";
import { clipCues, probeMp4, toSrt, toVtt, type AudioCueInput, type VideoRenderer } from "../renderer";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { aspectSlug, buildEpisodeVisualPlan, composeLayers, outputFor, type ComposeResult, type EpisodeVisualPlan, type VisualAssetProvider } from "../visual";
import { episodeOutputDir } from "./paths";
import { pacingFor } from "../production-config";
import { gateBlocks, gateFailureMessage, gateTargetSec, runVideoGate, writeGateReport } from "../quality-gate";

export interface VideoDeps {
  /** Nový provider pro každý běh (limit generování a upozornění platí na jeden render). */
  assets: () => VisualAssetProvider;
  renderer: VideoRenderer;
}

export interface GenerateVideoOptions {
  /** Rychlý náhled: nižší rozlišení a jen prvních N sekund. */
  preview?: boolean;
  /** Délka náhledu (výchozí z config/visual.json). */
  seconds?: number;
  /** Začátek náhledu na ose dílu. */
  from?: number;
  /**
   * Poměr stran. Výchozí = hlavní poměr formátu dílu (hlavní díl 16:9, krátký díl 9:16) → episode.mp4.
   * Jiný poměr se uloží jako varianta (episode-9x16.mp4, preview-9x16.mp4) a nemění stav dílu.
   */
  format?: AspectRatio;
  onProgress?: (fraction: number, stage: string) => void;
  runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
}

/** Vizuální plán dílu (bez obrázků a renderu) – pro přehled v UI a pro testy. */
export async function planEpisodeVisuals(ctx: ServiceContext, episodeId: string, format?: AspectRatio): Promise<EpisodeVisualPlan> {
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.audio) throw conflict(`Díl ${episodeId} ještě nemá audio – vizuální plán potřebuje jeho časovou osu.`, "audio_missing");
  const [world, characters] = await Promise.all([ctx.repo.getWorld(), ctx.repo.getCharacters()]);
  return buildEpisodeVisualPlan({ episode, world, characters, config: ctx.config.visual, aspect: format ?? mainAspectOf(ctx, episode) });
}

/**
 * Krok 4 – „Vygenerovat vizuály a vyrenderovat video“:
 * vizuální plán → obrázky (knihovna / generování / zástupné) → vrstvy → FFmpeg → MP4 s titulky.
 *
 *   OUTPUT_DIR/episodes/ep-002/
 *   ├── visual-plan.json            co je kdy vidět (segmenty, stavy, kamera, tabule, titulky)
 *   ├── visual/storyboard/*.png     náhled každého záběru
 *   ├── subtitles.srt, subtitles.vtt
 *   ├── preview.mp4                 rychlý náhled (nižší rozlišení, prvních N s)
 *   ├── episode.mp4                 celý díl v hlavním poměru stran formátu
 *   ├── visual-plan-9x16.json       varianta v jiném poměru stran (--format 9:16)
 *   └── episode-9x16.mp4 / preview-9x16.mp4
 */
export async function generateEpisodeVideo(ctx: ServiceContext, deps: VideoDeps, episodeId: string, opts: GenerateVideoOptions = {}): Promise<EpisodeScript> {
  const exclusive = opts.runExclusive ?? ((fn) => fn());
  const mode = opts.preview ? "preview" : "full";
  const cfg = ctx.config.visual;
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.audio) throw conflict(`Díl ${episodeId} ještě nemá audio – nejdřív ho vygeneruj (video se řídí časovou osou audia).`, "audio_missing");

  // FFmpeg ověřit hned – dřív, než se začnou kreslit nebo generovat obrázky.
  const check = await deps.renderer.check();
  if (!check.ok) {
    await exclusive(() => saveFailure(ctx, episodeId, deps.renderer.name, check.detail));
    throw new AppError(check.detail, 503, "renderer_unavailable");
  }

  const progress = opts.onProgress ?? (() => undefined);
  const outRoot = ctx.config.outputDir;
  const epDir = episodeOutputDir(outRoot, episode.id);
  const rel = (abs: string) => path.relative(outRoot, abs).split(path.sep).join("/");
  const [world, characters] = await Promise.all([ctx.repo.getWorld(), ctx.repo.getCharacters()]);
  const mainAspect = mainAspectOf(ctx, episode);
  const aspect = opts.format ?? mainAspect;
  const variant = aspect !== mainAspect;
  /** Přípona souborů varianty: „-9x16“; hlavní poměr bez přípony (zpětně kompatibilní cesty). */
  const sfx = variant ? `-${aspectSlug(aspect)}` : "";
  if (variant && !episode.video) {
    throw conflict(`Díl ${episodeId} nemá hlavní video (${mainAspect}) – varianta ${aspect} se ukládá k němu; nejdřív vyrenderuj hlavní video.`, "video_missing");
  }
  const output = mode === "preview" ? { ...outputFor(cfg, aspect, "preview"), audioBitrate: "96k" } : { ...outputFor(cfg, aspect, "video"), audioBitrate: cfg.video.audioBitrate };
  const total = episode.audio.totalDurationSeconds;
  const from = Math.min(Math.max(0, opts.from ?? 0), Math.max(0, total - 1));
  const range = mode === "preview" ? { start: from, end: Math.min(total, from + (opts.seconds ?? cfg.preview.seconds)) } : { start: 0, end: total };
  const provider = deps.assets();

  try {
    // 1) Vizuální plán
    progress(0.01, "Vizuální plán");
    const plan = buildEpisodeVisualPlan({ episode, world, characters, config: cfg, aspect });
    await mkdir(epDir, { recursive: true });
    const planFile = path.join(epDir, `visual-plan${sfx}.json`);
    await writeFile(planFile, `${JSON.stringify(plan, null, 2)}\n`, "utf8");

    // 2) Obrázky + vrstvy
    const framesDir = path.join(epDir, "visual", `${mode === "preview" ? "frames-preview" : "frames"}${sfx}`);
    await rm(framesDir, { recursive: true, force: true });
    const storyboardDir = mode === "full" && !variant ? path.join(epDir, "visual", "storyboard") : null;
    if (storyboardDir) await rm(storyboardDir, { recursive: true, force: true });
    // Obálka dialogové stopy (jen hlasy) → lip-sync a karaoke titulky.
    const voice = await loadVoice(ctx.config.outputDir, episode);
    const composed = await composeLayers({
      plan,
      voice,
      world,
      characters,
      provider,
      config: cfg,
      output,
      framesDir,
      storyboardDir,
      range,
      onProgress: (d, t) => progress(0.02 + 0.28 * (d / t), `Obrázky a vrstvy (${d}/${t})`),
    });

    // 3) Titulky
    const allCues = plan.segments.flatMap((s) => s.subtitles);
    const srtFile = path.join(epDir, `subtitles${sfx}.srt`);
    const vttFile = path.join(epDir, `subtitles${sfx}.vtt`);
    await writeFile(srtFile, toSrt(allCues, cfg.subtitles.showSpeaker), "utf8");
    await writeFile(vttFile, toVtt(allCues, cfg.subtitles.showSpeaker), "utf8");
    const workDir = path.join(epDir, "video", `work-${mode}${sfx}`);
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    let rangeSrt: string | null = null;
    if (cfg.subtitles.softTrack) {
      const clipped = clipCues(allCues, range);
      if (clipped.length) {
        rangeSrt = path.join(workDir, "subtitles.srt");
        await writeFile(rangeSrt, toSrt(clipped, cfg.subtitles.showSpeaker), "utf8");
      }
    }

    // 4) Render
    const outFile = path.join(epDir, `${mode === "preview" ? "preview" : "episode"}${sfx}.mp4`);
    const rendered = await deps.renderer.render({
      segments: composed.segments,
      range,
      output,
      audio: await audioInputs(outRoot, episode),
      subtitlesFile: rangeSrt,
      workDir,
      outFile,
      onProgress: (f, stage) => progress(0.3 + 0.7 * f, stage),
    });

    // 5) Ověření výsledku
    const info = await probeMp4(outFile);
    const expected = range.end - range.start;
    const warnings = [...plan.warnings, ...provider.warnings];
    const tolerance = 1 / output.fps + 0.05;
    if (Math.abs(info.durationSeconds - expected) > tolerance) {
      warnings.push(`Délka videa ${info.durationSeconds.toFixed(2)} s se liší od osy audia (${expected.toFixed(2)} s).`);
    }
    if (episode.audio.silent) warnings.push("Zvuk je z mock režimu (ticho) – pro skutečné hlasy nastav GEMINI_API_KEY (hlas Puck) nebo ELEVENLABS_API_KEY a přegeneruj audio.");
    await rm(workDir, { recursive: true, force: true });

    const render: VideoRender = {
      path: rel(outFile),
      renderer: deps.renderer.name,
      width: rendered.width,
      height: rendered.height,
      fps: rendered.fps,
      fromSeconds: range.start,
      durationSeconds: Math.round(info.durationSeconds * 1000) / 1000,
      sizeBytes: info.sizeBytes,
      renderedAt: nowIso(ctx),
      elapsedSeconds: Math.round(rendered.elapsedSeconds * 10) / 10,
    };
    const counts = assetCounts(composed);
    const summary: Omit<EpisodeVideo, "full" | "preview" | "storyboard"> = {
      planPath: rel(planFile),
      plannedAt: nowIso(ctx),
      segments: plan.segments.length,
      states: plan.segments.reduce((n, s) => n + s.states.length, 0),
      subtitles: allCues.length,
      boards: plan.segments.reduce((n, s) => n + s.boards.length, 0),
      assets: counts,
      subtitlesPath: rel(srtFile),
      subtitlesVttPath: rel(vttFile),
      warnings: [...new Set(warnings)],
    };
    const storyboard = composed.storyboard.map((s) => ({ sceneNumber: s.sceneNumber, shotNumber: s.shotNumber, label: s.label, startTimeSeconds: s.startTimeSeconds, path: rel(s.file) }));
    const assetNote = `${counts.library}× knihovna, ${counts.generated}× vygenerováno, ${counts.builtin}× vestavěná kresba`;

    // Varianta v jiném poměru stran: jen se uloží vedle hlavního videa (bez kontroly kvality a změny stavu dílu).
    if (variant) {
      return await exclusive(async () => {
        const fresh = await ctx.repo.getEpisode(episodeId);
        if (!fresh) throw notFound(`Díl ${episodeId}`);
        if (!fresh.video) throw conflict(`Díl ${episodeId} nemá hlavní video (${mainAspect}).`, "video_missing");
        const prev = fresh.video.variants?.find((v) => v.aspect === aspect);
        const v: VideoVariant = {
          aspect,
          planPath: summary.planPath,
          plannedAt: summary.plannedAt,
          full: mode === "full" ? render : (prev?.full ?? null),
          preview: mode === "preview" ? render : (prev?.preview ?? null),
          warnings: summary.warnings,
        };
        const variants = [...(fresh.video.variants ?? []).filter((x) => x.aspect !== aspect), v];
        const updated: EpisodeScript = { ...fresh, video: { ...fresh.video, variants } };
        await ctx.repo.commit({ episodes: [updated] });
        return updated;
      });
    }

    // 6) Kontrola kvality (krok 7) – jen celé video: soubory, délka, titulky, shoda scén s časovou osou.
    const gateCfg = ctx.config.operations.qualityGate;
    const gate =
      mode === "full" && gateCfg.enforce !== "off"
        ? await runVideoGate({
            episode: { ...episode, video: { ...summary, storyboard, full: render, preview: episode.video?.preview ?? null } },
            outputRoot: outRoot,
            cfg: gateCfg,
            targetSec: gateTargetSec(gateCfg, pacingFor(ctx.config.production, episodeFormat(episode)).targetSec, episode),
            minSec: pacingFor(ctx.config.production, episodeFormat(episode)).minSec ?? null,
            now: nowIso(ctx),
          })
        : null;

    const saved = await exclusive(async () => {
      const fresh = await ctx.repo.getEpisode(episodeId);
      if (!fresh) throw notFound(`Díl ${episodeId}`);
      const prev = fresh.video;
      const video: EpisodeVideo = {
        ...summary,
        aspect,
        variants: prev?.variants ?? [],
        storyboard: mode === "full" ? storyboard : (prev?.storyboard ?? []),
        full: mode === "full" ? render : (prev?.full ?? null),
        preview: mode === "preview" ? render : (prev?.preview ?? null),
      };
      const steps: ProductionStep[] = [
        ...fresh.production.steps.filter((s) => s.stage !== "visual" && (mode === "preview" || (s.stage !== "render" && s.stage !== "qa_video" && s.stage !== "qa_package"))),
        { stage: "visual", provider: provider.name, status: "done", outputRef: summary.planPath, note: `${summary.segments} segmentů, ${summary.states} vizuálních stavů, ${summary.boards} tabulí, ${summary.subtitles} titulků; obrázky: ${assetNote}.`, at: nowIso(ctx) },
      ];
      if (mode === "full") {
        steps.push({
          stage: "render",
          provider: deps.renderer.name,
          status: "done",
          outputRef: render.path,
          note: `${render.width}×${render.height} @ ${render.fps} fps, ${formatTime(render.durationSeconds)}, ${(render.sizeBytes / 1_048_576).toFixed(1)} MB, render ${render.elapsedSeconds} s.`,
          at: nowIso(ctx),
        });
      }
      if (gate) {
        steps.push({
          stage: "qa_video",
          provider: "quality-gate",
          status: gate.status === "fail" ? "failed" : "done",
          outputRef: `episodes/${episodeId}/quality-gate.md`,
          note: `Kontrola videa: ${gate.status.toUpperCase()} (${gate.checks.filter((c) => c.status === "pass").length}/${gate.checks.length} v pořádku, režim ${gate.enforce}).`,
          at: nowIso(ctx),
        });
      }
      const status = mode === "full" ? (fresh.production.status === "published" ? "published" : "produced") : fresh.production.status;
      // Nové celé video = nová kontrola videa; kontrola balíčku se vztahuje ke starému videu.
      const qualityGate = mode === "full" ? { video: gate, package: null } : (fresh.qualityGate ?? null);
      const updated: EpisodeScript = { ...fresh, video, qualityGate, production: { status, steps } };
      await ctx.repo.commit({ episodes: [updated] });
      return updated;
    });
    if (gate) {
      await writeGateReport(outRoot, episodeId, { video: gate, package: null });
      if (gateBlocks(gate)) throw new AppError(gateFailureMessage(gate, episodeId), 422, "quality_gate_failed");
    }
    return saved;
  } catch (err) {
    // Selhání varianty nemění stav hlavního renderu.
    if (!variant) await exclusive(() => saveFailure(ctx, episodeId, deps.renderer.name, (err as Error).message)).catch(() => undefined);
    throw err;
  }
}

/** Hlavní poměr stran dílu podle formátu (config/production.json › formats.<formát>.aspect). */
export function mainAspectOf(ctx: Pick<ServiceContext, "config">, episode: Pick<EpisodeScript, "format">): AspectRatio {
  const format = episodeFormat(episode);
  return ctx.config.production.formats?.[format]?.aspect ?? primaryAspect(format);
}

function assetCounts(c: ComposeResult) {
  const counts = { library: 0, generated: 0, builtin: 0, placeholder: 0 };
  for (const a of c.assets) counts[a.source]++;
  return counts;
}

/** Obálka hlasitosti dialogové stopy (bez hudby); chybí-li, vrátí null. */
async function loadVoice(outRoot: string, episode: EpisodeScript): Promise<VoiceEnvelope | null> {
  const rel = episode.audio?.fullMixPath;
  if (!rel) return null;
  const file = path.join(outRoot, rel);
  if (!existsSync(file)) return null;
  try {
    return voiceEnvelopeFromWav(await readFile(file));
  } catch {
    return null;
  }
}

/** Zvuk pro render: dialogová stopa + hudba/efekty z manifestu, které už mají soubor. */
async function audioInputs(outRoot: string, episode: EpisodeScript) {
  const a = episode.audio!;
  // Hotový mix (hlasy + hudba + efekty) ze zvukového studia → nic dalšího se nepřimíchává.
  const mixed = a.mixPath ? path.join(outRoot, a.mixPath) : null;
  if (mixed && existsSync(mixed)) return { dialogue: mixed, cues: [] as AudioCueInput[], ducking: { gainDb: 0, regions: [] as { start: number; end: number }[] } };
  const dialogue = a.fullMixPath ? path.join(outRoot, a.fullMixPath) : null;
  const manifestFile = path.join(outRoot, a.manifestPath);
  const cues: AudioCueInput[] = [];
  let ducking = { gainDb: 0, regions: [] as { start: number; end: number }[] };
  if (existsSync(manifestFile)) {
    const m = AudioManifestSchema.parse(JSON.parse(await readFile(manifestFile, "utf8")));
    ducking = { gainDb: m.ducking.gainDb, regions: m.ducking.regions.map((r) => ({ start: r.startTimeSeconds, end: r.endTimeSeconds })) };
    for (const c of m.tracks.music) {
      if (c.audioFilePath && existsSync(path.join(outRoot, c.audioFilePath))) {
        cues.push({ id: c.id, file: path.join(outRoot, c.audioFilePath), start: c.startTimeSeconds, end: c.endTimeSeconds, gainDb: c.gainDb, fadeInSec: c.fadeInSec, fadeOutSec: c.fadeOutSec, loop: true, ducking: c.ducking });
      }
    }
    for (const c of m.tracks.sfx) {
      if (c.audioFilePath && existsSync(path.join(outRoot, c.audioFilePath))) {
        cues.push({ id: c.id, file: path.join(outRoot, c.audioFilePath), start: c.startTimeSeconds, end: c.endTimeSeconds, gainDb: c.gainDb, fadeInSec: 0.05, fadeOutSec: 0.2, loop: c.kind === "ambience", ducking: false });
      }
    }
  }
  return { dialogue: dialogue && existsSync(dialogue) ? dialogue : null, cues, ducking };
}

async function saveFailure(ctx: ServiceContext, episodeId: string, provider: string, note: string) {
  const fresh = await ctx.repo.getEpisode(episodeId);
  if (!fresh) return;
  const steps = [...fresh.production.steps.filter((s) => s.stage !== "render"), { stage: "render" as const, provider, status: "failed" as const, outputRef: null, note, at: nowIso(ctx) }];
  await ctx.repo.commit({ episodes: [{ ...fresh, production: { ...fresh.production, steps } }] });
}
