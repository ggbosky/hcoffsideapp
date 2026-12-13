import type { AudioManifest } from "../audio/manifest";
import type { Character, EpisodeScript, WorldState } from "../domain";

/*
 * Kontrakty pro budoucí externí služby. Každá fáze má vlastní rozhraní a výsledek,
 * aby šlo jednotlivé služby (TTS, generování obrazu, render, publikace) vyměňovat nezávisle.
 * Publikace je zatím "stub", který zapisuje manifest (co by se nahrálo).
 */

export type StageStatus = "done" | "skipped" | "failed";

export interface ProductionContext {
  episode: EpisodeScript;
  world: WorldState;
  characters: Character[];
  /** Adresář pro výstupy tohoto dílu (např. data/runtime/output/episodes/ep-002). */
  outputDir: string;
  now: string;
}

interface StageResultBase {
  status: StageStatus;
  /** Hlavní výstup fáze (soubor/URL). */
  outputRef: string | null;
  note: string;
}

// ── audio ────────────────────────────────────────────────────────────────────
// Zvuk vyrábí modul `src/audio` (zvukové studio). Do dalších fází jde jeho manifest.
export interface AudioResult extends StageResultBase {
  manifest: AudioManifest;
}

// ── render ───────────────────────────────────────────────────────────────────
// Obraz a střih dělají moduly `src/visual` a `src/renderer` (pipeline/video-pipeline.ts).
// Do publikace jde hotové video.
export interface RenderResult extends StageResultBase {
  videoFile: string | null;
  durationSec: number;
}

// ── publisher (YouTube / TikTok / web…) ──────────────────────────────────────
export interface PublishResult extends StageResultBase {
  url: string | null;
}
export interface Publisher {
  readonly name: string;
  publish(ctx: ProductionContext, render: RenderResult): Promise<PublishResult>;
}

export interface ProductionProviders {
  publisher: Publisher;
}
