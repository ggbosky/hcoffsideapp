import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { runFfmpeg } from "../renderer/ffmpeg";
import { AlignmentError, alignRecording, clipToWav, type AlignReport, type AlignUnit } from "./alignment";
import type { AudioConfig } from "./config";
import type { EpisodeScript } from "../domain";
import { padTimelineToMinimum, type PaddedTimeline } from "./timeline";
import { TTSError, type TTSProvider, type TTSRequest } from "./tts-provider";
import type { VoiceProfile } from "../domain";
import { parseWav } from "./wav";

/**
 * Vlastní namluvení: uživatel přečte Word scénář, nahraje jednu nahrávku a aplikace ji rozstřihá
 * na repliky. Dál se s klipy zachází stejně jako s hlasem z TTS (časová osa, hudba, efekty, video).
 *
 *   OUTPUT_DIR/episodes/ep-001/recording/
 *   ├── original.mp3         nahrávka tak, jak ji uživatel nahrál
 *   ├── recording.wav        převedená na mono 24 kHz
 *   ├── clips/<klíč>.wav     rozstřižené klipy
 *   └── recording.json       popis + zpráva o rozstřihání
 */

export const RECORDING_SAMPLE_RATE = 24000;
export const MAX_RECORDING_BYTES = 400_000_000;
const ALLOWED_EXT = new Set([".mp3", ".wav", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".flac", ".wma", ".mp4", ".webm", ".aiff", ".aif"]);

export interface RecordingMeta {
  filename: string;
  uploadedAt: string;
  sha256: string;
  minPauseSec: number;
  /** Texty, ke kterým byla nahrávka přiřazena – změna scénáře se pozná porovnáním. */
  units: (AlignUnit & { scriptHash: string })[];
  report: AlignReport;
  /** Jak byla z klipů poskládána osa dílu (po případném prodloužení pauz do minima). */
  timeline?: { pauseBetweenLinesSec: number; shotTailSec: number; baseSec: number; totalSec: number; padded: boolean; shortBySec: number; minSec: number };
}

const hashText = (t: string) => createHash("sha256").update(t).digest("hex").slice(0, 12);
export const recordingDir = (epDir: string) => path.join(epDir, "recording");

export function safeExtension(filename: string): string {
  const ext = path.extname(filename || "").toLowerCase();
  return ALLOWED_EXT.has(ext) ? ext : ".bin";
}

/** Převede libovolný zvukový soubor na mono WAV 24 kHz (FFmpeg). */
export async function decodeToWav(ffmpegPath: string, input: string, output: string): Promise<void> {
  try {
    await runFfmpeg(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-vn", "-ac", "1", "-ar", String(RECORDING_SAMPLE_RATE), "-c:a", "pcm_s16le", output]);
  } catch (err) {
    throw new AlignmentError(`Soubor se nepodařilo přečíst jako zvuk (${(err as Error).message.split("\n").slice(-3).join(" ").trim()}). Zkus MP3, WAV nebo M4A.`);
  }
}

function toSamples(pcm: Buffer): Int16Array {
  const out = new Int16Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2);
  return out;
}

/** Zesílí tichou nahrávku (max. ×8), aby špička byla kolem −3 dBFS; hlasitější nechává. */
function normalize(samples: Int16Array): void {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]!));
  if (peak < 100) return;
  const gain = Math.min(8, (0.7 * 32767) / peak);
  if (gain <= 1.05) return;
  for (let i = 0; i < samples.length; i++) samples[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i]! * gain)));
}

async function writeClips(dir: string, samples: Int16Array, units: AlignUnit[], minPauseSec: number) {
  const result = alignRecording(samples, RECORDING_SAMPLE_RATE, units, {
    minPauseSec,
  });
  await rm(path.join(dir, "clips"), { recursive: true, force: true });
  await mkdir(path.join(dir, "clips"), { recursive: true });
  for (const u of result.units) await writeFile(path.join(dir, "clips", `${u.key}.wav`), clipToWav(u, RECORDING_SAMPLE_RATE));
  return result.report;
}

/** Uloží nahrávku, převede ji a rozstřihá podle scénáře. */
export async function importRecording(opts: {
  epDir: string;
  data: Buffer;
  filename: string;
  units: AlignUnit[];
  minPauseSec?: number;
  ffmpegPath: string;
  now: string;
}): Promise<RecordingMeta> {
  if (opts.data.length < 1000) throw new AlignmentError("Nahrávka je prázdná.");
  const dir = recordingDir(opts.epDir);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const original = path.join(dir, `original${safeExtension(opts.filename)}`);
  await writeFile(original, opts.data);
  const wavFile = path.join(dir, "recording.wav");
  await decodeToWav(opts.ffmpegPath, original, wavFile);
  const meta = await alignStored({
    dir,
    units: opts.units,
    minPauseSec: opts.minPauseSec ?? 0.45,
    filename: opts.filename,
    uploadedAt: opts.now,
    sha256: createHash("sha256").update(opts.data).digest("hex"),
  });
  return meta;
}

/** Znovu rozstřihne už nahranou nahrávku (např. s jinou minimální pauzou) – bez nového nahrávání. */
export async function realignRecording(opts: { epDir: string; units: AlignUnit[]; minPauseSec: number }): Promise<RecordingMeta> {
  const dir = recordingDir(opts.epDir);
  const prev = await readRecordingMeta(opts.epDir);
  if (!prev) throw new AlignmentError("Tento díl zatím nemá nahrávku.");
  return alignStored({
    dir,
    units: opts.units,
    minPauseSec: opts.minPauseSec,
    filename: prev.filename,
    uploadedAt: prev.uploadedAt,
    sha256: prev.sha256,
  });
}

async function alignStored(o: { dir: string; units: AlignUnit[]; minPauseSec: number; filename: string; uploadedAt: string; sha256: string }): Promise<RecordingMeta> {
  const wav = parseWav(await readFile(path.join(o.dir, "recording.wav")));
  if (wav.sampleRate !== RECORDING_SAMPLE_RATE || wav.channels !== 1) throw new AlignmentError("Převedená nahrávka má neočekávaný formát.");
  const samples = toSamples(wav.data);
  normalize(samples);
  const report = await writeClips(o.dir, samples, o.units, o.minPauseSec);
  const meta: RecordingMeta = {
    filename: o.filename,
    uploadedAt: o.uploadedAt,
    sha256: o.sha256,
    minPauseSec: o.minPauseSec,
    units: o.units.map((u) => ({ ...u, scriptHash: hashText(u.text) })),
    report,
  };
  await writeFile(path.join(o.dir, "recording.json"), JSON.stringify(meta, null, 2));
  return meta;
}

export async function readRecordingMeta(epDir: string): Promise<RecordingMeta | null> {
  try {
    return JSON.parse(await readFile(path.join(recordingDir(epDir), "recording.json"), "utf8")) as RecordingMeta;
  } catch {
    return null;
  }
}

/** Sedí scénář pořád s tím, k čemu byla nahrávka přiřazena? Vrací důvod nesouladu, nebo null. */
export function scriptMismatch(meta: RecordingMeta, units: AlignUnit[]): string | null {
  if (meta.units.length !== units.length) return `Scénář se od nahrávky liší (dřív ${meta.units.length} vět, teď ${units.length}).`;
  for (let i = 0; i < units.length; i++) {
    if (meta.units[i]!.key !== units[i]!.key || meta.units[i]!.scriptHash !== hashText(units[i]!.text)) return `Scénář se od nahrávky liší (věta ${i + 1}).`;
  }
  return null;
}

/** „Hlas“, který místo syntézy vrací klipy rozstřižené z nahrávky. */
export class RecordedProvider implements TTSProvider {
  readonly name = "recorded";
  readonly silent = false;
  readonly noCache = true;
  readonly cacheKey: string;
  constructor(
    private readonly epDir: string,
    meta: Pick<RecordingMeta, "sha256" | "minPauseSec">,
  ) {
    this.cacheKey = `recorded|${meta.sha256.slice(0, 16)}|${meta.minPauseSec}`;
  }
  checkVoice(_voice: VoiceProfile, _speakerId: string): string | null {
    return null;
  }
  async synthesize(req: TTSRequest): Promise<Buffer> {
    if (!req.key) throw new TTSError("Vlastní nahrávka potřebuje klíč klipu.");
    try {
      return await readFile(path.join(recordingDir(this.epDir), "clips", `${req.key}.wav`));
    } catch {
      throw new TTSError(`V nahrávce chybí klip „${req.key}“ – scénář se od nahrávky liší. Nahraj nahrávku znovu.`);
    }
  }
}

/**
 * Časová osa z rozstřižených klipů: základní pauzy z configu, a když by díl vyšel pod minimum,
 * pauzy se prodlouží (viz padTimelineToMinimum).
 */
export function planRecordedTimeline(episode: Pick<EpisodeScript, "scenes">, meta: Pick<RecordingMeta, "report">, base: AudioConfig["timeline"], minSec: number): PaddedTimeline {
  const frames = new Map(meta.report.perUnit.map((u) => [u.key, Math.round(u.durationSec * meta.report.sampleRate)]));
  return padTimelineToMinimum({
    episode,
    sampleRate: meta.report.sampleRate,
    lineFrames: new Map([...frames].filter(([k]) => k !== "intro" && k !== "outro")),
    introFrames: frames.get("intro") ?? null,
    outroFrames: frames.get("outro") ?? null,
    base,
    minSec,
  });
}

export async function writeRecordingMeta(epDir: string, meta: RecordingMeta): Promise<void> {
  await writeFile(path.join(recordingDir(epDir), "recording.json"), JSON.stringify(meta, null, 2));
}
