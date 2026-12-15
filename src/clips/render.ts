import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { EpisodeScript } from "../domain";
import { findFfmpeg, runFfmpeg } from "../renderer/ffmpeg";
import { toSrt, toVtt } from "../renderer/subtitles";
import { svgToPng } from "../visual/raster";
import { esc, FONT, svgDoc } from "../visual/svg";
import type { ClipPlan, ClipsConfig, ClipsManifest, EpisodeClip } from "./types";

/*
 * Střih klipů z hotového episode.mp4:
 *
 *   OUTPUT_DIR/episodes/ep-002/clips/
 *   ├── clips.json                 výběr, časy, popisky, soubory (manifest)
 *   ├── clip-01.mp4                16:9 výřez (titulky jsou vypálené z dílu)
 *   ├── clip-01.vertical.mp4       9:16 – rozmazané pozadí, obraz uprostřed, hook nahoře, výzva dole
 *   ├── clip-01.srt / .vtt         titulky přepočtené od začátku klipu
 *   └── clip-01.txt                popisek + hashtagy pro sociální sítě
 *
 * Klipy se řežou znovu jen při změně videa, nastavení nebo výběru (otisk v clips.json).
 */

export const clipsDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId, "clips");

export interface RenderClipsInput {
  episode: EpisodeScript;
  plan: ClipPlan;
  config: ClipsConfig;
  outputRoot: string;
  seriesTitle: string;
  now: string;
  ffmpegPath?: string | null;
  /** true = řezat i při shodném otisku. */
  force?: boolean;
}

export function clipsFingerprint(episode: EpisodeScript, plan: ClipPlan, config: ClipsConfig): string {
  const video = episode.video?.full ? [episode.video.full.path, episode.video.full.renderedAt, episode.video.full.sizeBytes] : null;
  const picks = plan.clips.map((c) => [c.kind, c.startTimeSeconds, c.endTimeSeconds, c.caption, c.hook]);
  return createHash("sha256").update(JSON.stringify({ v: 1, video, picks, config })).digest("hex").slice(0, 16);
}

export async function readClipsManifest(outputRoot: string, episodeId: string): Promise<ClipsManifest | null> {
  try {
    const m = JSON.parse(await readFile(path.join(clipsDir(outputRoot, episodeId), "clips.json"), "utf8")) as ClipsManifest;
    return m.version === 1 ? m : null;
  } catch {
    return null;
  }
}

/** Vyřízne klipy (je-li video a FFmpeg), zapíše titulky, popisky a manifest. */
export async function renderEpisodeClips(input: RenderClipsInput): Promise<ClipsManifest> {
  const { episode, plan, config, outputRoot } = input;
  const dir = clipsDir(outputRoot, episode.id);
  const rel = (abs: string) => path.relative(outputRoot, abs).split(path.sep).join("/");
  const fingerprint = clipsFingerprint(episode, plan, config);
  const previous = await readClipsManifest(outputRoot, episode.id);
  if (!input.force && previous?.fingerprint === fingerprint && previous.clips.every((c) => !c.file || existsSync(path.join(outputRoot, c.file)))) return previous;

  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const warnings = [...plan.warnings];
  const video = episode.video?.full ? path.join(outputRoot, episode.video.full.path) : null;
  const hasVideo = Boolean(video && existsSync(video));
  const ffmpeg = config.render && hasVideo ? await findFfmpeg(input.ffmpegPath ?? null) : null;
  if (config.render && !hasVideo) warnings.push("Díl zatím nemá video – klipy jsou jen naplánované (časy, titulky, popisky).");
  if (config.render && hasVideo && !ffmpeg) warnings.push("FFmpeg nenalezen – klipy se nevyřízly.");

  const clips: EpisodeClip[] = [];
  for (const planned of plan.clips) {
    const clip: EpisodeClip = structuredClone(planned);
    const base = path.join(dir, clip.id);
    const cues = clip.subtitles.map((s, i) => ({ id: `${clip.id}-${i + 1}`, start: s.start, end: s.end, speaker: s.speaker, text: s.text, lines: [s.text] }));
    await writeFile(`${base}.srt`, toSrt(cues));
    await writeFile(`${base}.vtt`, toVtt(cues));
    await writeFile(`${base}.txt`, `${clip.title}\n\n${clip.caption}\n\n${clip.hashtags.join(" ")}\n`);
    clip.files = { vertical: null, srt: rel(`${base}.srt`), vtt: rel(`${base}.vtt`), caption: rel(`${base}.txt`) };

    if (ffmpeg && video) {
      const seek = ["-ss", clip.startTimeSeconds.toFixed(3), "-i", video, "-t", clip.durationSeconds.toFixed(3)];
      const encode = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart"];
      try {
        await runFfmpeg(ffmpeg.path, ["-y", "-hide_banner", "-loglevel", "error", ...seek, "-map", "0:v:0", "-map", "0:a:0?", ...encode, `${base}.mp4`]);
        clip.file = rel(`${base}.mp4`);
      } catch (err) {
        warnings.push(`Klip ${clip.id} se nepodařilo vyříznout: ${(err as Error).message}`);
      }
      if (clip.file && config.vertical.enabled) {
        const { width: W, height: H } = config.vertical;
        const overlay = `${base}.overlay.png`;
        try {
          await writeFile(overlay, await svgToPng(verticalOverlaySvg(W, H, clip, input.seriesTitle, episode.episodeNumber)));
          const filter = [
            "[0:v]split=2[a][b]",
            `[a]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},boxblur=20:2,eq=brightness=-0.12[bg]`,
            // Obraz přiblížený na střed (postavy jsou uprostřed) – na mobilu větší než celý 16:9 pruh.
            `[b]scale=-2:${fgHeight(W, H)},crop=min(iw\\,${W}):ih[fg]`,
            "[bg][fg]overlay=(W-w)/2:(H-h)/2[base]",
            "[base][1:v]overlay=0:0:format=auto,format=yuv420p[v]",
          ].join(";");
          await runFfmpeg(ffmpeg.path, [
            // Zdroj = už vyříznutý 16:9 klip (bez nového hledání v celém dílu); délku určuje on.
            ...["-y", "-hide_banner", "-loglevel", "error", "-i", `${base}.mp4`, "-i", overlay],
            ...["-filter_complex", filter, "-map", "[v]", "-map", "0:a:0?", "-t", clip.durationSeconds.toFixed(3), ...encode, `${base}.vertical.mp4`],
          ]);
          clip.files.vertical = rel(`${base}.vertical.mp4`);
        } catch (err) {
          warnings.push(`Svislou verzi klipu ${clip.id} se nepodařilo vytvořit: ${(err as Error).message}`);
        } finally {
          await rm(overlay, { force: true });
        }
      }
    }
    clips.push(clip);
  }

  const manifest: ClipsManifest = {
    version: 1,
    episodeId: episode.id,
    createdAt: input.now,
    fingerprint,
    video: hasVideo ? rel(video!) : null,
    rendered: clips.some((c) => c.file !== null),
    clips,
    warnings: [...new Set(warnings)],
  };
  await writeFile(path.join(dir, "clips.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

/** Výška obrazu ve svislé verzi: 16:9 zvětšené tak, že se ořízne ~12 % z každé strany. */
export function fgHeight(W: number, H: number): number {
  return Math.min(Math.round(H * 0.5), Math.round(((W / 0.76) * 9) / 16 / 2) * 2);
}

/** Hook do max. 2 řádků po ~26 znacích (šířka 9:16 při velkém písmu); delší text se zkrátí. */
export function hookLines(hook: string, maxChars = 26): string[] {
  const words = hook.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if (!cur || `${cur} ${w}`.length <= maxChars) cur = cur ? `${cur} ${w}` : w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length <= 2) return lines;
  const second = lines.slice(1).join(" ");
  return [lines[0]!, `${second.slice(0, maxChars - 1).replace(/\s+\S*$/, "")}…`];
}

/** Průhledná vrstva svislé verze: pruh s názvem seriálu a hookem nahoře, výzva dole. */
export function verticalOverlaySvg(W: number, H: number, clip: Pick<EpisodeClip, "kind" | "hook">, series: string, episodeNumber: number): string {
  const s = W / 1080;
  const cta = clip.kind === "vote" ? "HLASUJ – ROZHODNI DALŠÍ DÍL" : "CELÝ DÍL NA KANÁLU";
  const accent = clip.kind === "vote" ? "#ffcc00" : clip.kind === "twist" ? "#ff5a5f" : "#4cc9f0";
  const body = `
  <rect x="0" y="0" width="${W}" height="${Math.round(330 * s)}" fill="#0b1d51" fill-opacity="0.82"/>
  <text x="${W / 2}" y="${Math.round(105 * s)}" font-family="${FONT}" font-size="${Math.round(44 * s)}" font-weight="bold" fill="#ffffff" text-anchor="middle">${esc(series.toUpperCase())} · DÍL ${episodeNumber}</text>
  ${hookLines(clip.hook)
    .map((line, i, all) => {
      const size = all.length > 1 ? 56 : 64;
      const y = all.length > 1 ? 195 + i * 72 : 225;
      return `<text x="${W / 2}" y="${Math.round(y * s)}" font-family="${FONT}" font-size="${Math.round(size * s)}" font-weight="bold" fill="${accent}" text-anchor="middle">${esc(line)}</text>`;
    })
    .join("\n  ")}
  <rect x="${Math.round(140 * s)}" y="${H - Math.round(250 * s)}" width="${W - Math.round(280 * s)}" height="${Math.round(110 * s)}" rx="${Math.round(55 * s)}" fill="${accent}"/>
  <text x="${W / 2}" y="${H - Math.round(178 * s)}" font-family="${FONT}" font-size="${Math.round(42 * s)}" font-weight="bold" fill="#0b1d51" text-anchor="middle">${esc(cta)}</text>`;
  return svgDoc(W, H, body);
}
