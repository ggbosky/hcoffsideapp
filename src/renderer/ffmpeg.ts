import { spawn } from "node:child_process";
import { createRequire } from "node:module";

/*
 * Kde vzít FFmpeg (v tomto pořadí):
 *   1. FFMPEG_PATH (proměnná prostředí / config)
 *   2. balíček ffmpeg-static (volitelná npm závislost – stáhne binárku pro Windows/macOS/Linux)
 *   3. `ffmpeg` v PATH (apt/brew/winget)
 */

export interface FfmpegBinary {
  path: string;
  source: "FFMPEG_PATH" | "ffmpeg-static" | "PATH";
  version: string;
}

let cached: Promise<FfmpegBinary | null> | null = null;

export function findFfmpeg(explicit: string | null = null): Promise<FfmpegBinary | null> {
  if (explicit) return probe(explicit, "FFMPEG_PATH");
  cached ??= (async () => {
    try {
      const require = createRequire(import.meta.url);
      const p = require("ffmpeg-static") as string | null;
      if (p) {
        const found = await probe(p, "ffmpeg-static");
        if (found) return found;
      }
    } catch {
      // ffmpeg-static není nainstalovaný
    }
    return probe("ffmpeg", "PATH");
  })();
  return cached;
}

async function probe(bin: string, source: FfmpegBinary["source"]): Promise<FfmpegBinary | null> {
  try {
    const { stdout } = await runFfmpeg(bin, ["-hide_banner", "-version"]);
    const version = /ffmpeg version (\S+)/.exec(stdout)?.[1] ?? "?";
    return { path: bin, source, version };
  } catch {
    return null;
  }
}

export class FfmpegError extends Error {
  override readonly name = "FfmpegError";
}

/**
 * Spustí FFmpeg. `onProgress` dostává zpracovaný čas výstupu v sekundách (z `-progress pipe:1`).
 */
export function runFfmpeg(bin: string, args: string[], onProgress?: (seconds: number) => void): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let partial = "";
    child.stdout.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text.length + stdout.length > 1_000_000 ? "" : text;
      if (!onProgress) return;
      partial += text;
      const lines = partial.split("\n");
      partial = lines.pop() ?? "";
      for (const line of lines) {
        const m = /^out_time_(?:us|ms)=(\d+)/.exec(line);
        if (m) onProgress(Number(m[1]) / 1_000_000);
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-20_000);
    });
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new FfmpegError(`FFmpeg skončil s kódem ${code}:\n${stderr.trim().split("\n").slice(-12).join("\n")}`));
    });
  });
}
