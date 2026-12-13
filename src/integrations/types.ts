import type { Character, EpisodeScript, WorldState } from "../domain";

/*
 * Kontrakty pro budoucí externí služby. Každá fáze má vlastní rozhraní a výsledek,
 * aby šlo jednotlivé služby (TTS, generování obrazu, render, publikace) vyměňovat nezávisle.
 * MVP obsahuje jen "stub" implementace, které zapisují manifesty (co by se vyrobilo).
 */

export type StageStatus = "done" | "skipped" | "failed";

export interface ProductionContext {
  episode: EpisodeScript;
  world: WorldState;
  characters: Character[];
  /** Adresář pro výstupy tohoto dílu (např. data/runtime/output/ep-002). */
  outputDir: string;
  now: string;
}

interface StageResultBase {
  status: StageStatus;
  /** Hlavní výstup fáze (soubor/URL). */
  outputRef: string | null;
  note: string;
}

// ── audio (TTS) ──────────────────────────────────────────────────────────────
export interface AudioCue {
  sceneNumber: number;
  shotNumber: number;
  lineIndex: number;
  characterId: string;
  text: string;
  emotion: string;
  delivery: string;
  voice: Character["voice"] | null;
  estimatedDurationSec: number;
  /** Cesta k vygenerovanému audio souboru (null u stubu). */
  audioFile: string | null;
}
export interface AudioResult extends StageResultBase {
  cues: AudioCue[];
}
export interface AudioProvider {
  readonly name: string;
  synthesizeEpisode(ctx: ProductionContext): Promise<AudioResult>;
}

// ── visual (obrázky / animace) ───────────────────────────────────────────────
export interface ShotVisual {
  sceneNumber: number;
  shotNumber: number;
  prompt: string;
  negativePrompt: string;
  referenceImages: string[];
  durationSec: number;
  imageFile: string | null;
  clipFile: string | null;
}
export interface VisualResult extends StageResultBase {
  shots: ShotVisual[];
}
export interface VisualProvider {
  readonly name: string;
  generateShots(ctx: ProductionContext): Promise<VisualResult>;
}

// ── renderer (složení videa) ─────────────────────────────────────────────────
export interface RenderResult extends StageResultBase {
  videoFile: string | null;
  durationSec: number;
}
export interface Renderer {
  readonly name: string;
  render(ctx: ProductionContext, audio: AudioResult, visual: VisualResult): Promise<RenderResult>;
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
  audio: AudioProvider;
  visual: VisualProvider;
  renderer: Renderer;
  publisher: Publisher;
}
