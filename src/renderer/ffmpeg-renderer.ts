import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ComposedSegment, FrameSpan } from "../visual/compose";
import type { CameraMove } from "../visual/plan";
import { findFfmpeg, runFfmpeg, type FfmpegBinary } from "./ffmpeg";
import type { RenderJob, RenderOutput, VideoRenderer } from "./video-renderer";

/**
 * Střižna přes FFmpeg (spouští se z Node, stejně jako ffprobe ve zvukovém studiu).
 *
 *   1. každý segment (úvod, scéna, výzva) zvlášť: snímky vrstvy scény → pohyb kamery (zoompan)
 *      → překrytí vrstvou rozhraní (titulky, tabule) → prolínačka → H.264,
 *      s přesným počtem snímků podle startTimeSeconds/durationSeconds segmentu,
 *      (segmenty běží souběžně – výchozí počet = polovina jader, max. 4; FFMPEG_JOBS přepíše),
 *   2. spojení segmentů bez překódování,
 *   3. přimíchání zvuku (dialogová stopa + hudba/efekty s duckingem) a titulků jako vypínatelné stopy.
 *
 * Časování: osa se dělí na snímky globálně (round(t × fps)), takže se zaokrouhlení nesčítá
 * a každá hranice scény sedí na ±½ snímku.
 */
export class FFmpegRenderer implements VideoRenderer {
  readonly name = "ffmpeg";
  private bin: FfmpegBinary | null = null;

  readonly concurrency: number;

  constructor(
    private readonly explicitPath: string | null = null,
    concurrency: number | null = null,
  ) {
    const cores = typeof os.availableParallelism === "function" ? os.availableParallelism() : (os.cpus?.().length ?? 1);
    this.concurrency = Math.max(1, Math.floor(concurrency ?? Math.min(4, Math.ceil(cores / 2))));
  }

  async check(): Promise<{ ok: boolean; detail: string }> {
    this.bin ??= await findFfmpeg(this.explicitPath);
    return this.bin
      ? { ok: true, detail: `FFmpeg ${this.bin.version} (${this.bin.source})` }
      : {
          ok: false,
          detail:
            "FFmpeg nenalezen. Spusť `npm install` (volitelný balíček ffmpeg-static stáhne FFmpeg automaticky), nebo FFmpeg nainstaluj (winget install ffmpeg / brew install ffmpeg / apt install ffmpeg), případně nastav FFMPEG_PATH.",
        };
  }

  async render(job: RenderJob): Promise<RenderOutput> {
    const started = Date.now();
    const status = await this.check();
    if (!this.bin) throw new Error(status.detail);
    const bin = this.bin.path;
    const { output, range } = job;
    const F = output.fps;
    const g0 = Math.round(range.start * F);
    const g1 = Math.round(range.end * F);
    const totalFrames = g1 - g0;
    if (totalFrames <= 0) throw new Error("Prázdný úsek k renderu.");
    await mkdir(job.workDir, { recursive: true });

    // 1) Segmenty – nezávislé, renderují se souběžně (zoompan/overlay jsou jednovláknové filtry)
    const jobs = job.segments
      .map((seg) => {
        const sStart = Math.round(seg.start * F);
        const sEnd = Math.round(seg.end * F);
        return { seg, sStart, sEnd, a: Math.max(sStart, g0), b: Math.min(sEnd, g1) };
      })
      .filter((j) => j.b > j.a)
      .map((j, i) => ({ ...j, file: path.join(job.workDir, `${String(i).padStart(3, "0")}-${j.seg.id}.mp4`), done: 0 }));
    const report = (label: string) => {
      const done = jobs.reduce((sum, j) => sum + j.done, 0);
      job.onProgress?.(Math.min(0.97, done / totalFrames) * 0.95, label);
    };
    await pool(jobs, this.concurrency, async (j) => {
      await this.renderSegment(bin, job, j.seg, j, j.file, (sec) => {
        j.done = Math.min(j.b - j.a, sec * F);
        report(j.seg.label);
      });
      j.done = j.b - j.a;
      report(j.seg.label);
    });
    const segFiles = jobs.map((j) => j.file);

    // 2) Spojení bez překódování
    const list = path.join(job.workDir, "segments.ffconcat");
    await writeFile(list, `ffconcat version 1.0\n${segFiles.map((f) => `file ${quote(f)}`).join("\n")}\n`);
    const video = path.join(job.workDir, "video.mp4");
    await runFfmpeg(bin, ["-y", "-hide_banner", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", video]);

    // 3) Zvuk + titulky
    job.onProgress?.(0.96, "Zvuk a titulky");
    await this.mux(bin, job, video, totalFrames / F);
    job.onProgress?.(1, "Hotovo");
    return { file: job.outFile, frames: totalFrames, width: output.width, height: output.height, fps: F, elapsedSeconds: (Date.now() - started) / 1000 };
  }

  private async renderSegment(
    bin: string,
    job: RenderJob,
    seg: ComposedSegment,
    f: { a: number; b: number; sStart: number; sEnd: number },
    outFile: string,
    onProgress: (sec: number) => void,
  ) {
    const { output } = job;
    const F = output.fps;
    const N = f.b - f.a;
    const base = outFile.replace(/\.mp4$/, "");
    await writeFile(`${base}.world.ffconcat`, concatList(seg.world, f.a, f.b, F));
    await writeFile(`${base}.ui.ffconcat`, concatList(seg.ui, f.a, f.b, F));

    const D = N / F;
    const fades: string[] = [];
    if (seg.fadeInSec > 0 && f.a === f.sStart) fades.push(`fade=t=in:st=0:d=${seg.fadeInSec}`);
    if (seg.fadeOutSec > 0 && f.b === f.sEnd) fades.push(`fade=t=out:st=${Math.max(0, D - seg.fadeOutSec).toFixed(4)}:d=${seg.fadeOutSec}`);
    const prep = `fps=${F},tpad=stop_mode=clone:stop_duration=2,trim=end_frame=${N},setpts=PTS-STARTPTS`;
    const graph = [
      `[0:v]${prep},${zoompan(seg.camera, f.a - f.sStart, f.sEnd - f.sStart, output.width, output.height, F)}[w]`,
      `[1:v]${prep},format=rgba[u]`,
      `[w][u]overlay=0:0:format=auto${fades.length ? `,${fades.join(",")}` : ""},format=yuv420p[v]`,
    ].join(";");

    await runFfmpeg(
      bin,
      [
        ...["-y", "-hide_banner", "-loglevel", "error", "-nostats", "-progress", "pipe:1"],
        ...["-f", "concat", "-safe", "0", "-i", `${base}.world.ffconcat`],
        ...["-f", "concat", "-safe", "0", "-i", `${base}.ui.ffconcat`],
        ...["-filter_complex", graph, "-map", "[v]", "-frames:v", String(N)],
        ...["-c:v", "libx264", "-preset", output.preset, "-crf", String(output.crf), "-pix_fmt", "yuv420p", "-r", String(F), "-g", String(F * 2)],
        outFile,
      ],
      onProgress,
    );
  }

  private async mux(bin: string, job: RenderJob, video: string, duration: number) {
    const { range, audio } = job;
    const args = ["-y", "-hide_banner", "-loglevel", "error", "-i", video];
    const filters: string[] = [];
    const mixInputs: string[] = [];
    let idx = 1;

    if (audio.dialogue) {
      args.push("-i", audio.dialogue);
      filters.push(`[${idx}:a]atrim=start=${range.start}:end=${range.end},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo[a${idx}]`);
      mixInputs.push(`[a${idx}]`);
      idx++;
    } else {
      filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a0]`);
      mixInputs.push("[a0]");
    }

    for (const cue of audio.cues) {
      const cs = Math.max(cue.start, range.start);
      const ce = Math.min(cue.end, range.end);
      if (ce - cs < 0.05) continue;
      if (cue.loop) args.push("-stream_loop", "-1");
      args.push("-i", cue.file);
      const offset = cs - cue.start;
      const len = ce - cs;
      const chain = [`atrim=start=${offset.toFixed(3)}:end=${(offset + len).toFixed(3)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo", `volume=${cue.gainDb}dB`];
      if (cue.fadeInSec > 0 && cs === cue.start) chain.push(`afade=t=in:st=0:d=${cue.fadeInSec}`);
      if (cue.fadeOutSec > 0 && ce === cue.end) chain.push(`afade=t=out:st=${Math.max(0, len - cue.fadeOutSec).toFixed(3)}:d=${cue.fadeOutSec}`);
      const delay = Math.round((cs - range.start) * 1000);
      chain.push(`adelay=${delay}:all=1`);
      if (cue.ducking) {
        for (const r of audio.ducking.regions) {
          const s = Math.max(r.start, cs) - range.start;
          const e = Math.min(r.end, ce) - range.start;
          if (e > s) chain.push(`volume=enable='between(t,${s.toFixed(3)},${e.toFixed(3)})':volume=${audio.ducking.gainDb}dB`);
        }
      }
      filters.push(`[${idx}:a]${chain.join(",")}[a${idx}]`);
      mixInputs.push(`[a${idx}]`);
      idx++;
    }
    filters.push(
      mixInputs.length > 1 ? `${mixInputs.join("")}amix=inputs=${mixInputs.length}:normalize=0:duration=first,alimiter=limit=0.95[aout]` : `${mixInputs[0]}anull[aout]`,
    );

    const subIdx = job.subtitlesFile ? idx : -1;
    if (job.subtitlesFile) args.push("-i", job.subtitlesFile);
    args.push("-filter_complex", filters.join(";"), "-map", "0:v", "-map", "[aout]");
    if (subIdx >= 0) args.push("-map", `${subIdx}:s`, "-c:s", "mov_text", "-metadata:s:s:0", "language=cze", "-metadata:s:s:0", "title=Čeština");
    args.push("-c:v", "copy", "-c:a", "aac", "-b:a", job.output.audioBitrate, "-t", duration.toFixed(4), "-movflags", "+faststart", job.outFile);
    await runFfmpeg(bin, args);
  }
}

/**
 * Seznam snímků pro concat demuxer: každý snímek platí přesný počet snímků videa
 * (hranice zaokrouhlené na globální mřížku), poslední se opakuje (vlastnost demuxeru).
 */
export function concatList(spans: FrameSpan[], a: number, b: number, fps: number): string {
  const lines = ["ffconcat version 1.0"];
  let cursor = a;
  let last: string | null = null;
  const valid = spans.filter((s) => Math.round(s.end * fps) > a && Math.round(s.start * fps) < b);
  valid.forEach((s, i) => {
    const end = i === valid.length - 1 ? b : Math.min(b, Math.max(cursor, Math.round(s.end * fps)));
    const frames = end - cursor;
    if (frames <= 0) return;
    lines.push(`file ${quote(s.file)}`, `duration ${(frames / fps).toFixed(6)}`);
    cursor = end;
    last = s.file;
  });
  if (!last) throw new Error("Segment nemá žádný snímek.");
  lines.push(`file ${quote(last)}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Pohyb kamery přes zoompan: přiblížení a střed se plynule (smoothstep) mění po celou
 * dobu segmentu. `offset` = kolik snímků segmentu je před vyrenderovaným úsekem (náhled).
 */
export function zoompan(cam: CameraMove, offset: number, segFrames: number, w: number, h: number, fps: number): string {
  const p = `min(1,max(0,(on+${offset})/${Math.max(1, segFrames - 1)}))`;
  const e = `(${p})*(${p})*(3-2*(${p}))`;
  const z = cam.fromZoom === cam.toZoom ? `${cam.fromZoom}` : `${cam.fromZoom}+(${(cam.toZoom - cam.fromZoom).toFixed(5)})*${e}`;
  const cx = cam.fromX === cam.toX ? `${cam.fromX}` : `${cam.fromX}+(${(cam.toX - cam.fromX).toFixed(5)})*${e}`;
  // Punch-in: skokové přiblížení během emotivní repliky (čas v sekundách od začátku segmentu).
  const t = `((on+${offset})/${fps})`;
  const punches = (cam.punches ?? []).map((pz) => `${(pz.zoom - 1).toFixed(4)}*between(${t},${pz.start.toFixed(3)},${pz.end.toFixed(3)})`);
  const zz = punches.length ? `(${z})*(1+${punches.join("+")})` : z;
  return `zoompan=z='${zz}':x='(iw-iw/zoom)*(${cx})':y='(ih-ih/zoom)*${cam.y}':d=1:s=${w}x${h}:fps=${fps}`;
}

/** Spustí `fn` pro všechny položky, nejvýš `limit` najednou. */
async function pool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

const quote = (file: string) => `'${file.replace(/'/g, "'\\''")}'`;
