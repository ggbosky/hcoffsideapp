import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Character, EpisodeAudio, EpisodeScript, NarrationSegment, WorldState } from "../domain";
import type { AudioConfig } from "./config";
import { AudioManifestSchema, type AudioManifest, type DialogueCue, type NarrationCue } from "./manifest";
import { measureAudioFile } from "./measure";
import { planCues } from "./sound-design";
import { loadMusicLibrary } from "./music-library";
import { renderSoundtrack } from "./soundtrack";
import { buildTimeline, lineKey, type Timeline } from "./timeline";
import { TTSError, type TTSProvider, type TTSRequest } from "./tts-provider";
import { VoiceRegistry, type ResolvedVoice } from "./voices";
import { encodeWav, framesToSeconds, parseWav, sameFormat, type PcmFormat } from "./wav";

export interface StudioInput {
  episode: EpisodeScript;
  characters: Character[];
  world: WorldState;
  provider: TTSProvider;
  config: AudioConfig;
  /** Kořen výstupů (OUTPUT_DIR); cesty ve scénáři a manifestu jsou relativní k němu. */
  outputRoot: string;
  now: string;
  /** Cílová délka dílu (podle formátu); výchozí world.series.targetEpisodeLengthSec. */
  targetSec?: number;
  /** Vlastní hudba z knihovny (assets/music) – nahradí generovanou podle druhu. */
  music?: { dir: string; ffmpegPath: string | null } | null;
  onProgress?: (done: number, total: number) => void;
}

export interface StudioResult {
  /** Scénář doplněný o časování (scény, záběry, repliky) a souhrn `audio`. */
  episode: EpisodeScript;
  manifest: AudioManifest;
}

interface Job {
  key: string; // lineKey nebo "intro"/"outro"
  file: string; // absolutní cesta klipu
  request: TTSRequest;
  speaker: ResolvedVoice;
}

interface Clip {
  job: Job;
  frames: number;
  format: PcmFormat;
  pcm: Buffer;
  cached: boolean;
}

/**
 * Zvukové studio: scénář → namluvené klipy → změřená stopáž → časová osa → stopy scén + manifest.
 * Zapisuje jen soubory; uložení scénáře do úložiště řeší volající (pipeline).
 *
 *   OUTPUT_DIR/episodes/ep-002/
 *   ├── audio/lines/s01-sh02-l01-trener-bohous.wav   klip každé repliky
 *   ├── audio/narration/intro.wav, outro.wav         vypravěč
 *   ├── audio/scene-001.wav …                        dialogová stopa scény (přesně na délku scény)
 *   ├── audio/episode-dialogue.wav                   celá dialogová stopa dílu
 *   └── audio-manifest.json                          časová osa: repliky, SFX, hudba s duckingem
 */
export async function renderEpisodeAudio(input: StudioInput): Promise<StudioResult> {
  const { episode, provider, config, outputRoot } = input;
  const warnings: string[] = [];
  const voices = new VoiceRegistry(input.characters, input.world);
  const epDir = path.join(outputRoot, "episodes", episode.id);
  const audioDir = path.join(epDir, "audio");
  const rel = (abs: string) => path.relative(outputRoot, abs).split(path.sep).join("/");

  // 1) Seznam klipů v přesném pořadí scénáře + kontrola hlasů (dřív, než se utratí kredity).
  const jobs = collectJobs(input, voices, audioDir, warnings);
  const voiceErrors = [...new Set(jobs.map((j) => provider.checkVoice(j.speaker.voice, j.speaker.speakerId)).filter((e) => e !== null))];
  if (voiceErrors.length) throw new TTSError(`Nelze namluvit díl ${episode.id}:\n- ${voiceErrors.join("\n- ")}`);
  if (!jobs.some((j) => j.key !== "intro" && j.key !== "outro")) warnings.push("Díl nemá žádné repliky k namluvení.");

  // 2) Syntéza (s cache) a měření každého uloženého souboru.
  await rm(audioDir, { recursive: true, force: true });
  await mkdir(path.join(audioDir, "lines"), { recursive: true });
  await mkdir(path.join(audioDir, "narration"), { recursive: true });
  let done = 0;
  const clips = await mapPool(jobs, config.tts.concurrency, async (job) => {
    const clip = await synthesizeClip(job, provider, config, outputRoot);
    input.onProgress?.(++done, jobs.length);
    return clip;
  });

  const format = clips[0]?.format ?? { sampleRate: config.tts.mock.sampleRate, channels: 1, bitsPerSample: 16 as const };
  for (const c of clips) {
    if (!sameFormat(c.format, format)) {
      throw new TTSError(`Klip ${rel(c.job.file)} má jiný formát (${c.format.sampleRate} Hz) než ostatní (${format.sampleRate} Hz).`);
    }
  }
  const byKey = new Map(clips.map((c) => [c.job.key, c]));

  // 3) Časová osa ze změřených délek.
  const lineFrames = new Map(clips.filter((c) => c.job.key !== "intro" && c.job.key !== "outro").map((c) => [c.job.key, c.frames]));
  const timeline = buildTimeline({
    episode,
    sampleRate: format.sampleRate,
    lineFrames,
    introFrames: byKey.get("intro")?.frames ?? null,
    outroFrames: byKey.get("outro")?.frames ?? null,
    settings: config.timeline,
  });
  const sec = (frames: number) => framesToSeconds(frames, format.sampleRate);

  // 4) Dialogové stopy scén a celého dílu – klipy položené na osu s přesností na vzorek.
  const sceneFiles = new Map<number, string>();
  if (config.export.sceneStems) {
    for (const st of timeline.scenes) {
      const file = path.join(audioDir, `scene-${String(st.sceneNumber).padStart(3, "0")}.wav`);
      const pcm = mixdown(st.startFrame, st.frames, format, placements(timeline, byKey, st.sceneNumber));
      await writeFile(file, encodeWav(pcm, format));
      const measured = await measureAudioFile(file);
      if (measured.frames !== st.frames) throw new Error(`Stopa ${rel(file)} má ${measured.frames} vzorků, očekáváno ${st.frames}.`);
      sceneFiles.set(st.sceneNumber, rel(file));
    }
  }
  let fullMixPath: string | null = null;
  if (config.export.fullMix) {
    const file = path.join(audioDir, "episode-dialogue.wav");
    await writeFile(file, encodeWav(mixdown(0, timeline.totalFrames, format, placements(timeline, byKey, null)), format));
    fullMixPath = rel(file);
  }

  // 5) Scénář doplněný o časování.
  const updated: EpisodeScript = structuredClone(episode);
  const dialogue: DialogueCue[] = [];
  for (const scene of updated.scenes) {
    const st = timeline.scenes.find((s) => s.sceneNumber === scene.sceneNumber)!;
    scene.startTimeSeconds = sec(st.startFrame);
    scene.durationSeconds = sec(st.frames);
    const sceneFile = sceneFiles.get(scene.sceneNumber);
    if (sceneFile) scene.audioFilePath = sceneFile;
    for (const shot of scene.shots) {
      const sht = st.shots.find((s) => s.shotNumber === shot.shotNumber)!;
      shot.startTimeSeconds = sec(sht.startFrame);
      shot.endTimeSeconds = sec(sht.startFrame + sht.frames);
      for (const lt of sht.lines) {
        const line = shot.dialogue[lt.lineIndex]!;
        const clip = byKey.get(lineKey(lt.sceneNumber, lt.shotNumber, lt.lineIndex))!;
        line.audioFilePath = rel(clip.job.file);
        line.startTimeSeconds = sec(lt.startFrame);
        line.durationSeconds = sec(lt.frames);
        dialogue.push({
          id: `line-s${pad(lt.sceneNumber)}-sh${pad(lt.shotNumber)}-l${pad(lt.lineIndex + 1)}`,
          sceneNumber: lt.sceneNumber,
          shotNumber: lt.shotNumber,
          lineIndex: lt.lineIndex,
          characterId: line.characterId,
          speaker: clip.job.speaker.speakerName,
          voiceId: clip.job.speaker.voice.voiceId,
          text: clip.job.request.text,
          emotion: line.emotion,
          delivery: line.delivery,
          audioFilePath: line.audioFilePath,
          cached: clip.cached,
          startTimeSeconds: line.startTimeSeconds,
          endTimeSeconds: sec(lt.startFrame + lt.frames),
          durationSeconds: line.durationSeconds,
        });
      }
    }
  }

  const narration: NarrationCue[] = [];
  const narrationSegments: NarrationSegment[] = [];
  for (const kind of ["intro", "outro"] as const) {
    const seg = timeline[kind];
    const clip = byKey.get(kind);
    if (!seg || !clip) continue;
    const common = { text: clip.job.request.text, audioFilePath: rel(clip.job.file), startTimeSeconds: sec(seg.startFrame), durationSeconds: sec(seg.frames) };
    narrationSegments.push({ kind, ...common });
    narration.push({
      id: `narration-${kind}`,
      kind,
      speaker: clip.job.speaker.speakerName,
      voiceId: clip.job.speaker.voice.voiceId,
      cached: clip.cached,
      endTimeSeconds: sec(seg.startFrame + seg.frames),
      ...common,
    });
  }

  // 6) Zvukové efekty, hudba, ducking.
  const speech = [...narration, ...dialogue].map((c) => ({ startTimeSeconds: c.startTimeSeconds, endTimeSeconds: c.endTimeSeconds }));
  let cues = planCues(updated, timeline, config, speech);

  // 7) Hudba a efekty: vygenerují se a smíchají s dialogem do finální stopy (episode-mix.wav).
  let mixPath: string | null = null;
  if (config.export.soundtrackMix && format.channels === 1) {
    const library = input.music ? await loadMusicLibrary(input.music.dir, input.music.ffmpegPath, format.sampleRate, episode.episodeNumber - 1) : null;
    warnings.push(...(library?.warnings ?? []));
    const sound = await renderSoundtrack({
      musicTracks: library?.tracks,
      dialoguePcm: mixdown(0, timeline.totalFrames, format, placements(timeline, byKey, null)),
      sampleRate: format.sampleRate,
      music: cues.music,
      sfx: cues.sfx,
      duckingRegions: cues.duckingRegions,
      config,
      audioDir,
      rel,
    });
    cues = { ...cues, music: sound.music, sfx: sound.sfx };
    mixPath = sound.mixPath;
  }

  const total = sec(timeline.totalFrames);
  const target = input.targetSec ?? input.world.series.targetEpisodeLengthSec;
  if (total < target * 0.5) warnings.push(`Díl trvá ${formatTime(total)}, cíl je ${formatTime(target)} – scénář je na tento formát krátký.`);
  if (total > target * 1.25) warnings.push(`Díl trvá ${formatTime(total)}, cíl je ${formatTime(target)} – zvaž zkrácení.`);
  if (provider.silent) warnings.push("Mock režim: klipy jsou tiché, délky jsou odhad podle počtu znaků.");

  const manifestFile = path.join(epDir, "audio-manifest.json");
  const manifest = AudioManifestSchema.parse({
    version: 1,
    episodeId: episode.id,
    title: episode.title,
    generatedAt: input.now,
    provider: provider.name,
    silent: provider.silent,
    sampleRate: format.sampleRate,
    channels: format.channels,
    totalDurationSeconds: total,
    targetDurationSeconds: target,
    settings: {
      pauseBetweenLinesSec: config.timeline.pauseBetweenLinesSec,
      shotLeadInSec: config.timeline.shotLeadInSec,
      shotTailSec: config.timeline.shotTailSec,
      minShotSec: config.timeline.minShotSec,
      respectScriptedShotDuration: config.timeline.respectScriptedShotDuration,
    },
    fullMixPath,
    mixPath,
    scenes: timeline.scenes.map((st) => ({
      sceneNumber: st.sceneNumber,
      locationId: episode.scenes.find((s) => s.sceneNumber === st.sceneNumber)!.locationId,
      audioFilePath: sceneFiles.get(st.sceneNumber) ?? null,
      startTimeSeconds: sec(st.startFrame),
      endTimeSeconds: sec(st.startFrame + st.frames),
      durationSeconds: sec(st.frames),
    })),
    shots: timeline.scenes.flatMap((st) =>
      st.shots.map((s) => ({
        sceneNumber: s.sceneNumber,
        shotNumber: s.shotNumber,
        scriptedDurationSec: s.scriptedSec,
        startTimeSeconds: sec(s.startFrame),
        endTimeSeconds: sec(s.startFrame + s.frames),
        durationSeconds: sec(s.frames),
      })),
    ),
    tracks: { dialogue, narration, sfx: cues.sfx, music: cues.music },
    ducking: {
      gainDb: config.music.duckingGainDb,
      attackSec: config.music.attackSec,
      releaseSec: config.music.releaseSec,
      regions: cues.duckingRegions,
    },
    warnings,
  });
  await writeFile(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");

  const audio: EpisodeAudio = {
    provider: provider.name,
    silent: provider.silent,
    generatedAt: input.now,
    sampleRate: format.sampleRate,
    pauseBetweenLinesSec: config.timeline.pauseBetweenLinesSec,
    totalDurationSeconds: total,
    targetDurationSeconds: target,
    lines: dialogue.length,
    cachedLines: clips.filter((c) => c.cached && c.job.key !== "intro" && c.job.key !== "outro").length,
    narration: narrationSegments,
    fullMixPath,
    mixPath,
    manifestPath: rel(manifestFile),
    warnings,
  };
  updated.audio = audio;
  return { episode: updated, manifest };
}

// ── pomocné funkce ───────────────────────────────────────────────────────────

/** Odstraní scénické poznámky v závorkách – TTS je nemá číst nahlas. */
export function cleanTextForTts(text: string): string {
  return text
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Texty vypravěče (úvod, výzva k hlasování) – null, když je vypravěč vypnutý. */
export function narrationTexts(
  episode: Pick<EpisodeScript, "episodeNumber" | "title" | "logline" | "nextVote" | "format" | "recap"> & { hook?: string },
  world: Pick<WorldState, "series">,
  config: { narration: Pick<AudioConfig["narration"], "intro" | "outro" | "introTemplate" | "outroTemplate"> & Partial<AudioConfig["narration"]> },
): { intro: string | null; outro: string | null } {
  const n = config.narration;
  const short = episode.format === "daily_short";
  const options = episode.nextVote.options.map((o) => o.label).join(", nebo ");
  const introTpl = short ? (n.shortIntroTemplate ?? n.introTemplate) : episode.episodeNumber === 1 && n.pilotIntroTemplate ? n.pilotIntroTemplate : n.introTemplate;
  const outroTpl = short ? (n.shortOutroTemplate ?? n.outroTemplate) : n.outroTemplate;
  let intro = n.intro ? fillTemplate(introTpl, { hook: hookSentence(episode.hook), series: world.series.title, number: episode.episodeNumber, title: episode.title, logline: episode.logline }) : null;
  // Hlavní díl: vypravěč připomene krátké díly od posledního hlavního dílu (kontinuita mezi formáty).
  const recap = !short && episode.recap?.length ? episode.recap.map((r) => r.summary.replace(/[.!?…]+$/, "")).join("; ") : null;
  if (intro && recap && n.recapTemplate) intro = `${intro} ${fillTemplate(n.recapTemplate, { recap })}`;
  return {
    intro,
    outro: n.outro ? [fillTemplate(outroTpl, { question: episode.nextVote.question, options }), !short && n.promoSentence ? n.promoSentence.trim() : ""].filter(Boolean).join(" ") : null,
  };
}

/** Háček jako samostatná věta (s tečkou na konci); bez háčku prázdný řetězec. */
function hookSentence(hook: string | undefined): string {
  const h = hook?.trim();
  if (!h) return "";
  return /[.!?…]$/.test(h) ? h : `${h}.`;
}

function fillTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (m, key: string) => (key in vars ? String(vars[key]) : m)).replace(/\s+/g, " ").trim();
}

function collectJobs(input: StudioInput, voices: VoiceRegistry, audioDir: string, warnings: string[]): Job[] {
  const { episode, world, config } = input;
  const jobs: Job[] = [];
  const narratorJob = (key: "intro" | "outro", text: string): Job => ({
    key,
    file: path.join(audioDir, "narration", `${key}.wav`),
    speaker: voices.narrator,
    request: { key, text, voice: voices.narrator.voice, speakerId: voices.narrator.speakerId, emotion: "vypravěč", delivery: voices.narrator.voice.deliveryNotes },
  });

  const narration = narrationTexts(episode, world, config);
  if (narration.intro) jobs.push(narratorJob("intro", narration.intro));

  for (const scene of episode.scenes) {
    for (const shot of scene.shots) {
      const texts = shot.dialogue.map((l) => cleanTextForTts(l.text));
      shot.dialogue.forEach((line, lineIndex) => {
        const text = texts[lineIndex]!;
        if (!text) {
          warnings.push(`Scéna ${scene.sceneNumber}, záběr ${shot.shotNumber}: replika ${lineIndex + 1} je prázdná – přeskočena.`);
          return;
        }
        const speaker = voices.resolve(line.characterId, warnings);
        jobs.push({
          key: lineKey(scene.sceneNumber, shot.shotNumber, lineIndex),
          file: path.join(audioDir, "lines", `s${pad(scene.sceneNumber)}-sh${pad(shot.shotNumber)}-l${pad(lineIndex + 1)}-${line.characterId}.wav`),
          speaker,
          request: {
            key: lineKey(scene.sceneNumber, shot.shotNumber, lineIndex),
            text,
            voice: speaker.voice,
            speakerId: speaker.speakerId,
            emotion: line.emotion,
            delivery: line.delivery,
            previousText: texts[lineIndex - 1] || undefined,
            nextText: texts[lineIndex + 1] || undefined,
          },
        });
      });
    }
  }

  if (narration.outro) jobs.push(narratorJob("outro", narration.outro));
  return jobs;
}

/** Soubor v TTS cache pro daný požadavek (stejný text, hlas a kontext = stejný klip). */
function cacheFileFor(r: TTSRequest, provider: TTSProvider, outputRoot: string): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([provider.cacheKey, r.voice, r.text, r.previousText ?? "", r.nextText ?? ""]))
    .digest("hex")
    .slice(0, 32);
  return path.join(outputRoot, ".tts-cache", `${hash}.wav`);
}

/** Jedna věta k namluvení v pořadí scénáře – podklad pro Word scénář a střih vlastní nahrávky. */
export interface SpeechUnit {
  key: string;
  kind: "intro" | "outro" | "line";
  sceneNumber: number | null;
  speakerId: string;
  speakerName: string;
  text: string;
  emotion: string;
  delivery: string;
}

export function speechUnits(input: Pick<StudioInput, "episode" | "characters" | "world" | "config">): SpeechUnit[] {
  const voices = new VoiceRegistry(input.characters, input.world);
  const jobs = collectJobs({ ...input, provider: null as never, outputRoot: "", now: "" }, voices, "", []);
  return jobs.map((j) => {
    return {
      key: j.key,
      kind: j.key === "intro" ? "intro" : j.key === "outro" ? "outro" : "line",
      sceneNumber: j.key === "intro" || j.key === "outro" ? null : Number(j.key.split("-")[0]),
      speakerId: j.speaker.speakerId,
      speakerName: j.speaker.speakerName,
      text: j.request.text,
      emotion: j.request.emotion,
      delivery: j.request.delivery,
    };
  });
}

export interface SpeechEstimate {
  clips: number;
  chars: number;
  /** Klipy a znaky, které v cache nejsou – ty se skutečně pošlou poskytovateli (a zaplatí). */
  uncachedClips: number;
  uncachedChars: number;
}

/**
 * Kolik by se namlouvalo – BEZ volání poskytovatele (krok 7: odhad nákladů před TTS).
 * Používá stejný seznam klipů i klíč cache jako skutečné namlouvání.
 */
export function estimateEpisodeSpeech(input: Omit<StudioInput, "now" | "onProgress">): SpeechEstimate {
  const voices = new VoiceRegistry(input.characters, input.world);
  const audioDir = path.join(input.outputRoot, "episodes", input.episode.id, "audio");
  const jobs = collectJobs({ ...input, now: "" }, voices, audioDir, []);
  const est: SpeechEstimate = { clips: 0, chars: 0, uncachedClips: 0, uncachedChars: 0 };
  for (const j of jobs) {
    est.clips++;
    est.chars += j.request.text.length;
    if (!(input.config.tts.cache && existsSync(cacheFileFor(j.request, input.provider, input.outputRoot)))) {
      est.uncachedClips++;
      est.uncachedChars += j.request.text.length;
    }
  }
  return est;
}

async function synthesizeClip(job: Job, provider: TTSProvider, config: AudioConfig, outputRoot: string): Promise<Clip> {
  const r = job.request;
  const cacheFile = cacheFileFor(r, provider, outputRoot);

  let audio: Buffer;
  let cached = false;
  const useCache = config.tts.cache && !provider.noCache;
  if (useCache && existsSync(cacheFile)) {
    audio = await readFile(cacheFile);
    cached = true;
  } else {
    try {
      audio = await provider.synthesize(r);
    } catch (err) {
      if (err instanceof TTSError) throw err;
      throw new TTSError(`TTS selhalo pro „${r.speakerId}“: ${(err as Error).message}`, false, err);
    }
    if (useCache) {
      await mkdir(path.dirname(cacheFile), { recursive: true });
      await writeFile(cacheFile, audio);
    }
  }
  await writeFile(job.file, audio);

  // Délka se měří z uloženého souboru (ne z odhadu).
  const measured = await measureAudioFile(job.file);
  if (measured.frames === null || measured.sampleRate === null) throw new TTSError(`Klip ${job.file} není WAV – studio potřebuje WAV/PCM.`);
  const wav = parseWav(audio);
  return { job, frames: measured.frames, format: { sampleRate: wav.sampleRate, channels: wav.channels, bitsPerSample: 16 }, pcm: wav.data, cached };
}

/** Kde na ose leží který klip (pro konkrétní scénu, nebo pro celý díl při sceneNumber = null). */
function placements(timeline: Timeline, clips: Map<string, Clip>, sceneNumber: number | null): { startFrame: number; pcm: Buffer }[] {
  const out: { startFrame: number; pcm: Buffer }[] = [];
  const add = (key: string, startFrame: number) => {
    const c = clips.get(key);
    if (c) out.push({ startFrame, pcm: c.pcm });
  };
  if (sceneNumber === null && timeline.intro) add("intro", timeline.intro.startFrame);
  for (const st of timeline.scenes) {
    if (sceneNumber !== null && st.sceneNumber !== sceneNumber) continue;
    for (const shot of st.shots) for (const l of shot.lines) add(lineKey(l.sceneNumber, l.shotNumber, l.lineIndex), l.startFrame);
  }
  if (sceneNumber === null && timeline.outro) add("outro", timeline.outro.startFrame);
  return out;
}

/** Ticho dané délky, do kterého se na své pozice zkopírují klipy (repliky se nepřekrývají). */
function mixdown(originFrame: number, frames: number, format: PcmFormat, items: { startFrame: number; pcm: Buffer }[]): Buffer {
  const bpf = format.channels * 2;
  const out = Buffer.alloc(frames * bpf);
  for (const item of items) item.pcm.copy(out, (item.startFrame - originFrame) * bpf);
  return out;
}

async function mapPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failed: unknown = null;
  const worker = async () => {
    while (failed === null && next < items.length) {
      const i = next++;
      try {
        results[i] = await fn(items[i]!);
      } catch (err) {
        failed ??= err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  if (failed !== null) throw failed;
  return results;
}

const pad = (n: number) => String(n).padStart(2, "0");

export function formatTime(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
