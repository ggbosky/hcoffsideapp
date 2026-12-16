import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseWav } from "../audio/wav";
import type { EpisodeScript } from "../domain";
import { probeMp4 } from "../renderer/mp4-probe";
import type { PublishConfig } from "./config";
import { findAiTells } from "./copy-lint";

export type CheckStatus = "pass" | "warn" | "fail";

export interface QualityCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** Varování, které v živém režimu publikaci zablokuje (např. tichý mock zvuk). */
  blocksLive: boolean;
}

export interface QualityReport {
  status: CheckStatus;
  /** Lze publikovat naostro (žádné „fail“ ani varování blokující živou publikaci). */
  liveReady: boolean;
  checks: QualityCheck[];
  measured: {
    videoDurationSeconds: number | null;
    audioDurationSeconds: number | null;
    width: number | null;
    height: number | null;
    fps: number | null;
    sizeBytes: number | null;
    audioPeakDbfs: number | null;
    audioRmsDbfs: number | null;
  };
}

/**
 * Kontrolní report kvality před publikací: existence a čitelnost MP4, stopy obrazu a zvuku,
 * shoda délky se zvukovou osou, rozlišení, hlasitost (špička, RMS, ticho, ořez), titulky,
 * zástupné obrázky a upozornění ze scénáře.
 */
export async function buildQualityReport(episode: EpisodeScript, outputRoot: string, cfg: PublishConfig["quality"]): Promise<QualityReport> {
  const checks: QualityCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string, blocksLive = false) => checks.push({ id, label, status, detail, blocksLive });
  const measured: QualityReport["measured"] = {
    videoDurationSeconds: null,
    audioDurationSeconds: episode.audio?.totalDurationSeconds ?? null,
    width: null,
    height: null,
    fps: episode.video?.full?.fps ?? null,
    sizeBytes: null,
    audioPeakDbfs: null,
    audioRmsDbfs: null,
  };

  // ── video ──
  const full = episode.video?.full;
  const videoFile = full ? path.join(outputRoot, full.path) : null;
  if (!full || !videoFile || !existsSync(videoFile)) {
    add("video.file", "Video dílu", "fail", "episode.mp4 neexistuje – nejdřív vyrenderuj celé video.");
  } else {
    try {
      const info = await probeMp4(videoFile);
      const v = info.tracks.find((t) => t.handler === "vide");
      const a = info.tracks.find((t) => t.handler === "soun");
      measured.videoDurationSeconds = info.durationSeconds;
      measured.sizeBytes = info.sizeBytes;
      measured.width = v?.width ?? null;
      measured.height = v?.height ?? null;
      add("video.file", "Video dílu", "pass", `${full.path}, ${(info.sizeBytes / 1_048_576).toFixed(1)} MB`);
      add("video.tracks", "Stopy obrazu a zvuku", v && a ? "pass" : "fail", `obraz: ${v ? (v.codec ?? "ano") : "CHYBÍ"}, zvuk: ${a ? (a.codec ?? "ano") : "CHYBÍ"}`);
      if (episode.audio) {
        const drift = Math.abs(info.durationSeconds - episode.audio.totalDurationSeconds);
        add(
          "video.duration",
          "Délka videa = zvuková osa",
          drift <= cfg.maxDriftSec ? "pass" : drift <= 1 ? "warn" : "fail",
          `video ${info.durationSeconds.toFixed(2)} s, audio ${episode.audio.totalDurationSeconds.toFixed(2)} s (rozdíl ${drift.toFixed(3)} s, limit ${cfg.maxDriftSec} s)`,
        );
      }
      if (v?.width && v.height) {
        // Svislé video (9:16) se porovnává s otočeným minimem (1080×1920 ≙ 1920×1080).
        const vertical = v.height > v.width;
        const [minW, minH] = vertical ? [Math.min(cfg.minWidth, cfg.minHeight), Math.max(cfg.minWidth, cfg.minHeight)] : [cfg.minWidth, cfg.minHeight];
        const ok = v.width >= minW && v.height >= minH;
        add("video.resolution", "Rozlišení", ok ? "pass" : "warn", `${v.width}×${v.height}${vertical ? " (na výšku)" : ""}${ok ? "" : ` (doporučeno aspoň ${minW}×${minH})`}`);
      }
    } catch (err) {
      add("video.tracks", "Čitelnost MP4", "fail", `MP4 nejde přečíst: ${(err as Error).message}`);
    }
  }

  // ── zvuk ──
  const audio = episode.audio;
  if (!audio) {
    add("audio.exists", "Zvuk", "fail", "Díl nemá audio.");
  } else {
    add(
      "audio.voice",
      "Skutečné hlasy",
      audio.silent ? "warn" : "pass",
      audio.silent ? `Zvuk je tichý mock (${audio.provider}) – naostro publikovat nelze, nastav GEMINI_API_KEY (hlas Puck) nebo ELEVENLABS_API_KEY a přegeneruj audio.` : `${audio.provider}, ${audio.lines} replik`,
      audio.silent,
    );
    const ratio = audio.totalDurationSeconds / audio.targetDurationSeconds;
    add(
      "audio.length",
      "Délka dílu vůči cíli",
      ratio >= cfg.minDurationRatio ? "pass" : "warn",
      `${Math.round(audio.totalDurationSeconds)} s z cílových ${audio.targetDurationSeconds} s (${Math.round(ratio * 100)} %)`,
    );
    const mix = audio.fullMixPath ? path.join(outputRoot, audio.fullMixPath) : null;
    if (mix && existsSync(mix) && !audio.silent) {
      try {
        const lv = levels(parseWav(await readFile(mix)));
        measured.audioPeakDbfs = lv.peakDbfs;
        measured.audioRmsDbfs = lv.rmsDbfs;
        const clipping = lv.peakDbfs > -0.1;
        const quiet = lv.rmsDbfs < -40;
        add(
          "audio.levels",
          "Hlasitost dialogu",
          clipping || quiet ? "warn" : "pass",
          `špička ${fmtDb(lv.peakDbfs)}, RMS ${fmtDb(lv.rmsDbfs)}${clipping ? " – hrozí ořez (clipping)" : ""}${quiet ? " – velmi tiché" : ""}`,
        );
      } catch (err) {
        add("audio.levels", "Hlasitost dialogu", "warn", `Stopu nejde změřit: ${(err as Error).message}`);
      }
    }
  }

  // ── titulky, obraz, scénář ──
  const v = episode.video;
  if (v) {
    const srt = v.subtitlesPath ? path.join(outputRoot, v.subtitlesPath) : null;
    add("subtitles", "Titulky", srt && existsSync(srt) && v.subtitles > 0 ? "pass" : "warn", srt ? `${v.subtitles} titulků (${v.subtitlesPath})` : "chybí soubor titulků");
    add(
      "visual.assets",
      "Obrázky postav a pozadí",
      v.assets.placeholder > 0 ? "warn" : "pass",
      v.assets.placeholder > 0
        ? `${v.assets.placeholder}× nouzový zástupný obrázek – doplň knihovnu assets/ (nebo OPENAI_API_KEY) a video přerenderuj.`
        : `${v.assets.library}× knihovna, ${v.assets.generated}× vygenerováno, ${v.assets.builtin ?? 0}× vestavěná kresba`,
    );
  }
  // Texty pro diváka (název, háček, anotace, výzva k hlasování) bez „strojových“ frází.
  const surface = [episode.title, episode.hook ?? "", episode.logline, episode.synopsis, episode.nextVote.question, ...episode.nextVote.options.map((o) => o.label)].join("\n");
  const tells = findAiTells(surface);
  add("copy.tells", "Texty bez strojových frází", tells.length ? "warn" : "pass", tells.length ? tells.map((t) => `${t.rule}: „${t.match}“`).join(" · ") : "název, háček i výzva jsou čisté");
  if (episode.qa.warnings.length) add("script.qa", "Kontrola scénáře", "warn", episode.qa.warnings.join(" · "));

  const status: CheckStatus = checks.some((c) => c.status === "fail") ? "fail" : checks.some((c) => c.status === "warn") ? "warn" : "pass";
  const liveReady = status !== "fail" && !checks.some((c) => c.blocksLive && c.status !== "pass");
  return { status, liveReady, checks, measured };
}

/** Špička a RMS v dBFS (16bit PCM). */
export function levels(wav: { data: Buffer; bitsPerSample: number }): { peakDbfs: number; rmsDbfs: number } {
  if (wav.bitsPerSample !== 16) throw new Error(`Podporováno jen 16bit PCM (je ${wav.bitsPerSample} bit).`);
  let peak = 0;
  let sum = 0;
  const n = Math.floor(wav.data.length / 2);
  for (let i = 0; i < n; i++) {
    const s = Math.abs(wav.data.readInt16LE(i * 2)) / 32768;
    if (s > peak) peak = s;
    sum += s * s;
  }
  const db = (x: number) => (x > 0 ? Math.round(20 * Math.log10(x) * 10) / 10 : -Infinity);
  return { peakDbfs: db(peak), rmsDbfs: db(Math.sqrt(sum / Math.max(1, n))) };
}

const fmtDb = (n: number) => (Number.isFinite(n) ? `${n} dBFS` : "ticho");

export function formatQualityReport(r: QualityReport): string {
  const icon = { pass: "✅", warn: "⚠️", fail: "❌" } as const;
  const lines = [`# Kontrola kvality: ${icon[r.status]} ${r.status.toUpperCase()}${r.liveReady ? "" : " – naostro zatím nepublikovat"}`, ""];
  for (const c of r.checks) lines.push(`- ${icon[c.status]} **${c.label}** – ${c.detail}${c.blocksLive && c.status !== "pass" ? " _(blokuje živou publikaci)_" : ""}`);
  return `${lines.join("\n")}\n`;
}
