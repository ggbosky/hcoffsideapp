import type { PublishConfig } from "../publisher/config";

export type ClipKind = "humor" | "twist" | "vote";
export type ClipsConfig = PublishConfig["clips"];

export interface ClipSubtitle {
  /** Čas od začátku klipu (s). */
  start: number;
  end: number;
  speaker: string | null;
  text: string;
}

/**
 * Krátký klip / upoutávka z dílu (Shorts, Reels, TikTok).
 * Časy jsou na ose dílu; titulky v `subtitles` jsou přepočtené od začátku klipu.
 */
export interface EpisodeClip {
  id: string;
  kind: ClipKind;
  title: string;
  /** Krátký text do obrazu svislé verze (max. ~40 znaků). */
  hook: string;
  /** Popisek pro sociální sítě (bez hashtagů). */
  caption: string;
  hashtags: string[];
  sceneNumber: number;
  sceneNumbers: number[];
  shotNumbers: number[];
  startTimeSeconds: number;
  durationSeconds: number;
  endTimeSeconds: number;
  score: number;
  /** Proč byl úsek vybrán (pro schvalovatele). */
  reasons: string[];
  quote: { speaker: string; text: string } | null;
  subtitles: ClipSubtitle[];
  /** Vyříznuté MP4 16:9 relativně k OUTPUT_DIR (null = zatím nevyříznuto). */
  file: string | null;
  files: {
    vertical: string | null;
    srt: string | null;
    vtt: string | null;
    caption: string | null;
  };
}

/** Výsledek výběru (bez souborů). */
export interface ClipPlan {
  episodeId: string;
  measured: boolean;
  totalSec: number;
  clips: EpisodeClip[];
  warnings: string[];
}

/** OUTPUT_DIR/episodes/<id>/clips/clips.json */
export interface ClipsManifest {
  version: 1;
  episodeId: string;
  createdAt: string;
  /** Otisk vstupů (video, nastavení, výběr) – shodný otisk = klipy se nemusí řezat znovu. */
  fingerprint: string;
  video: string | null;
  rendered: boolean;
  clips: EpisodeClip[];
  warnings: string[];
}
