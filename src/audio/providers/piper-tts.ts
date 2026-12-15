import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { VoiceProfile } from "../../domain";
import { runFfmpeg } from "../../renderer/ffmpeg";
import { TTSError, type TTSProvider, type TTSRequest } from "../tts-provider";
import { encodeWav, monoFormat, parseWav } from "../wav";

/** Úprava hlasu jedné postavy (z config/audio.json → tts.piper.voices). */
export interface PiperVoiceTuning {
  pitch: number;
  formant: "preserved" | "shifted";
  lengthScale: number;
  gainDb: number;
  model?: string;
}

export interface PiperOptions {
  /** Spustitelný soubor + případné úvodní argumenty (např. [node, fake-piper.mjs] v testech). */
  command: string[];
  /** Cesta k výchozímu hlasovému modelu (.onnx). */
  modelPath: string;
  /** Složka s dalšími modely (pro `voices[...].model`). */
  voicesDir: string;
  /** FFmpeg pro posun výšky, EQ a kompresi (cesta nebo funkce, která ho najde); bez něj jen převzorkování a hlasitost. */
  ffmpegPath: string | null | (() => Promise<string | null>);
  sampleRate: number;
  timeoutSec: number;
  noiseScale: number;
  noiseW: number;
  sentenceSilenceSec: number;
  voices: Record<string, PiperVoiceTuning>;
}

const DEFAULT_TUNING: PiperVoiceTuning = { pitch: 0, formant: "preserved", lengthScale: 1, gainDb: 0 };

/** Emoce → tempo a hlasitost (Piper sám emoce neumí, tak aspoň výraz přes tempo a dynamiku). */
export function emotionShape(emotion: string, delivery: string): { tempo: number; gainDb: number } {
  const e = `${emotion} ${delivery}`.toLowerCase();
  let tempo = 1;
  let gainDb = 0;
  if (/nadšen|vztek|zlob|angry|excit|panik|zděš|rozčil|křik|křič|radost|triumf|naléhav/.test(e)) {
    tempo = 0.92;
    gainDb = 1.5;
  } else if (/smut|dojet|únav|unaven|sad|šept|rozpak|obav|zklam|tich/.test(e)) {
    tempo = 1.08;
    gainDb = -1.5;
  }
  if (/šept/.test(delivery.toLowerCase())) gainDb -= 3;
  return { tempo, gainDb };
}

/**
 * Piper TTS – offline neuronový hlas zdarma (český model cs_CZ-jirka). Každá replika = jedno spuštění
 * `piper --model … --output_file …` s textem na stdin. Postavy se odliší posunem výšky (FFmpeg rubberband),
 * tempem a hlasitostí; výstup se sjednotí na mono WAV se zadanou vzorkovací frekvencí.
 */
export class PiperProvider implements TTSProvider {
  readonly name = "piper";
  readonly silent = false;
  readonly cacheKey: string;
  private rubberband: Promise<boolean> | null = null;
  private ffmpeg: Promise<string | null> | null = null;

  constructor(private readonly opts: PiperOptions) {
    if (!opts.command.length) throw new TTSError("Piper: chybí spustitelný soubor.");
    const tuning = createHash("sha1").update(JSON.stringify(opts.voices)).digest("hex").slice(0, 10);
    this.cacheKey = `piper|${path.basename(opts.modelPath)}|${opts.sampleRate}|${opts.noiseScale}|${opts.noiseW}|${tuning}`;
  }

  checkVoice(): string | null {
    return null;
  }

  tuningFor(speakerId: string): PiperVoiceTuning {
    return { ...DEFAULT_TUNING, ...(this.opts.voices[speakerId] ?? {}) };
  }

  async synthesize(req: TTSRequest): Promise<Buffer> {
    const text = req.text.replace(/\s+/g, " ").trim();
    if (!text) throw new TTSError(`Prázdná replika (${req.speakerId}).`);
    const tuning = this.tuningFor(req.speakerId);
    const shape = emotionShape(req.emotion, req.delivery);
    const speed = req.voice.speed > 0 ? req.voice.speed : 1;
    const lengthScale = clamp((1 / speed) * tuning.lengthScale * shape.tempo, 0.5, 2);
    const model = tuning.model ? path.join(this.opts.voicesDir, `${tuning.model}.onnx`) : this.opts.modelPath;

    const dir = await mkdtemp(path.join(tmpdir(), "piper-"));
    try {
      const raw = path.join(dir, "raw.wav");
      await this.runPiper(text, [
        "--model",
        model,
        "--output_file",
        raw,
        "--length_scale",
        lengthScale.toFixed(3),
        "--noise_scale",
        String(this.opts.noiseScale),
        "--noise_w",
        String(this.opts.noiseW),
        "--sentence_silence",
        String(this.opts.sentenceSilenceSec),
      ]);
      const gainDb = tuning.gainDb + shape.gainDb;
      const ffmpeg = await this.ffmpegBin();
      if (ffmpeg) {
        const out = path.join(dir, "out.wav");
        await runFfmpeg(ffmpeg, ["-hide_banner", "-y", "-i", raw, "-af", await this.filterChain(tuning, gainDb), "-ac", "1", "-ar", String(this.opts.sampleRate), "-c:a", "pcm_s16le", out]);
        return normalizeWav(await readFile(out), this.opts.sampleRate, 0);
      }
      return normalizeWav(await readFile(raw), this.opts.sampleRate, gainDb);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** Řetězec filtrů: výška → čistota (highpass, prezence) → komprese → hlasitost. */
  async filterChain(tuning: PiperVoiceTuning, gainDb: number): Promise<string> {
    const f: string[] = [];
    if (Math.abs(tuning.pitch) >= 0.05) {
      const ratio = 2 ** (tuning.pitch / 12);
      if (await this.hasRubberband()) {
        f.push(`rubberband=pitch=${ratio.toFixed(5)}:formant=${tuning.formant}`);
      } else {
        // Záloha bez rubberbandu: změna rychlosti přehrávání + korekce tempa.
        f.push(`asetrate=22050*${ratio.toFixed(5)}`, `aresample=22050`, `atempo=${(1 / ratio).toFixed(5)}`);
      }
    }
    f.push("highpass=f=80", "equalizer=f=3000:t=q:w=1.2:g=2.5", "equalizer=f=250:t=q:w=1:g=-1.5");
    f.push("acompressor=threshold=-18dB:ratio=3:attack=8:release=120:makeup=2");
    if (Math.abs(gainDb) >= 0.05) f.push(`volume=${gainDb.toFixed(2)}dB`);
    f.push(`aresample=${this.opts.sampleRate}`);
    return f.join(",");
  }

  private ffmpegBin(): Promise<string | null> {
    const f = this.opts.ffmpegPath;
    this.ffmpeg ??= typeof f === "function" ? f().catch(() => null) : Promise.resolve(f);
    return this.ffmpeg;
  }

  private hasRubberband(): Promise<boolean> {
    this.rubberband ??= this.ffmpegBin().then((bin) =>
      bin
        ? runFfmpeg(bin, ["-hide_banner", "-filters"])
            .then(({ stdout }) => /\brubberband\b/.test(stdout))
            .catch(() => false)
        : false,
    );
    return this.rubberband;
  }

  private runPiper(text: string, args: string[]): Promise<void> {
    const [exe, ...prefix] = this.opts.command;
    return new Promise((resolve, reject) => {
      const child = spawn(exe!, [...prefix, ...args], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new TTSError(`Piper nestihl repliku do ${this.opts.timeoutSec} s.`, true));
      }, this.opts.timeoutSec * 1000);
      child.stderr.on("data", (d: Buffer) => {
        stderr = (stderr + d.toString("utf8")).slice(-2000);
      });
      child.on("error", (err) => {
        clearTimeout(timer);
        reject(new TTSError(`Piper nejde spustit (${exe}): ${err.message}. Spusť „npm run voices:install“.`, false, err));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new TTSError(`Piper skončil s kódem ${code}: ${stderr.trim().split("\n").pop() ?? ""}`, false));
      });
      child.stdin.on("error", () => undefined);
      child.stdin.end(`${text}\n`, "utf8");
    });
  }
}

/** Převede libovolný 16bit WAV na mono s cílovou frekvencí (lineární převzorkování) a použije zesílení. */
export function normalizeWav(buf: Buffer, sampleRate: number, gainDb: number): Buffer {
  const wav = parseWav(buf);
  const ch = wav.channels;
  const inFrames = Math.floor(wav.data.length / (2 * ch));
  const mono = new Float32Array(inFrames);
  for (let i = 0; i < inFrames; i++) {
    let s = 0;
    for (let c = 0; c < ch; c++) s += wav.data.readInt16LE((i * ch + c) * 2);
    mono[i] = s / ch / 32768;
  }
  const ratio = wav.sampleRate / sampleRate;
  const outFrames = Math.max(1, Math.round(inFrames / ratio));
  const gain = 10 ** (gainDb / 20);
  const out = Buffer.alloc(outFrames * 2);
  for (let i = 0; i < outFrames; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const t = pos - i0;
    const a = mono[Math.min(i0, inFrames - 1)] ?? 0;
    const b = mono[Math.min(i0 + 1, inFrames - 1)] ?? 0;
    const v = Math.max(-1, Math.min(1, (a + (b - a) * t) * gain));
    out.writeInt16LE(Math.round(v * 32767), i * 2);
  }
  return encodeWav(out, monoFormat(sampleRate));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export type { VoiceProfile };
