import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runFfmpeg } from "../renderer/ffmpeg";
import type { MusicMood } from "./synth";
import { pcm16ToFloat } from "./synth";
import { parseWav } from "./wav";

/*
 * Vlastní hudba (volitelné): soubory ve složce knihovny `assets/music/` nahradí generovanou hudbu.
 * Název souboru říká, kam patří (stačí začátek názvu):
 *
 *   theme… / znelka…     znělka pod úvodem a výzvou k hlasování
 *   bed… / podkres…      klidný podkres pod scénou
 *   tension… / napeti…   napětí, honička, průšvih
 *
 * MP3, WAV, OGG, M4A i FLAC. Víc souborů stejného druhu se v dílech střídá (podle čísla dílu).
 * Doporučení: hudba bez autorských nároků (např. YouTube Audio Library), hraje se ve smyčce.
 */

const PREFIX: Record<MusicMood, string[]> = {
  theme: ["theme", "znelka", "znělka", "intro"],
  bed: ["bed", "podkres", "klid"],
  tension: ["tension", "napeti", "napětí", "akce"],
};
const AUDIO_EXT = [".mp3", ".wav", ".ogg", ".m4a", ".flac", ".aac"];

/** Najde soubory hudby v knihovně podle druhu (seřazené podle názvu). */
export async function findMusicFiles(dir: string): Promise<Record<MusicMood, string[]>> {
  const out: Record<MusicMood, string[]> = { theme: [], bed: [], tension: [] };
  if (!existsSync(dir)) return out;
  const names = (await readdir(dir)).filter((n) => AUDIO_EXT.includes(path.extname(n).toLowerCase())).sort();
  for (const name of names) {
    const lower = name.toLowerCase();
    for (const mood of Object.keys(PREFIX) as MusicMood[]) {
      if (PREFIX[mood].some((p) => lower.startsWith(p))) {
        out[mood].push(path.join(dir, name));
        break;
      }
    }
  }
  return out;
}

/**
 * Načte pro každý druh jednu skladbu (střídá se podle `pick`, např. čísla dílu) jako mono float
 * ve vzorkovací frekvenci dialogu. Bez FFmpegu nebo souborů vrátí prázdný výsledek.
 */
export async function loadMusicLibrary(dir: string, ffmpegPath: string | null, sampleRate: number, pick = 0): Promise<{ tracks: Partial<Record<MusicMood, Float32Array>>; files: Partial<Record<MusicMood, string>>; warnings: string[] }> {
  const files = await findMusicFiles(dir);
  const tracks: Partial<Record<MusicMood, Float32Array>> = {};
  const used: Partial<Record<MusicMood, string>> = {};
  const warnings: string[] = [];
  const any = Object.values(files).some((f) => f.length);
  if (!any) return { tracks, files: used, warnings };
  if (!ffmpegPath) return { tracks, files: used, warnings: ["Vlastní hudba v knihovně se nepoužila: chybí FFmpeg."] };
  const tmp = await mkdtemp(path.join(os.tmpdir(), "hc-music-"));
  try {
    for (const mood of Object.keys(files) as MusicMood[]) {
      const list = files[mood];
      if (!list.length) continue;
      const file = list[Math.abs(pick) % list.length]!;
      const out = path.join(tmp, `${mood}.wav`);
      try {
        await runFfmpeg(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-i", file, "-vn", "-ac", "1", "-ar", String(sampleRate), "-c:a", "pcm_s16le", out]);
        const wav = parseWav(await readFile(out));
        const buf = pcm16ToFloat(wav.data);
        // Hlasitost srovnat na ~-16 dBFS RMS, ať vlastní skladby sedí do mixu jako generované.
        let sum = 0;
        for (const v of buf) sum += v * v;
        const rms = Math.sqrt(sum / Math.max(1, buf.length));
        const g = rms > 1e-5 ? Math.min(4, 0.16 / rms) : 1;
        for (let i = 0; i < buf.length; i++) buf[i] = Math.max(-1, Math.min(1, buf[i]! * g));
        if (buf.length > sampleRate) {
          tracks[mood] = buf;
          used[mood] = path.basename(file);
        }
      } catch (err) {
        warnings.push(`Hudbu „${path.basename(file)}“ se nepodařilo načíst: ${(err as Error).message}`);
      }
    }
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  return { tracks, files: used, warnings };
}
