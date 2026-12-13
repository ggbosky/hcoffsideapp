import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { parseWav } from "./wav";

const run = promisify(execFile);

export interface MeasuredAudio {
  durationSeconds: number;
  /** Jen u WAV: přesný počet vzorků a frekvence. */
  frames: number | null;
  sampleRate: number | null;
  method: "wav-header" | "ffprobe";
}

/**
 * Změří délku audio souboru:
 *  - WAV přesně z hlavičky (bez závislostí),
 *  - ostatní formáty (MP3, OGG…) přes `ffprobe`, je-li nainstalované.
 */
export async function measureAudioFile(file: string): Promise<MeasuredAudio> {
  const buf = await readFile(file);
  if (buf.toString("ascii", 0, 4) === "RIFF") {
    const wav = parseWav(buf);
    return { durationSeconds: wav.durationSeconds, frames: wav.frames, sampleRate: wav.sampleRate, method: "wav-header" };
  }
  return { durationSeconds: await ffprobeDuration(file), frames: null, sampleRate: null, method: "ffprobe" };
}

export async function ffprobeDuration(file: string): Promise<number> {
  try {
    const { stdout } = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
    const seconds = Number.parseFloat(stdout.trim());
    if (!Number.isFinite(seconds)) throw new Error(`neočekávaný výstup "${stdout.trim()}"`);
    return seconds;
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    throw new Error(
      missing
        ? `Délku ${file} nelze změřit: soubor není WAV a ffprobe (FFmpeg) není nainstalovaný.`
        : `ffprobe selhal pro ${file}: ${(err as Error).message}`,
    );
  }
}
