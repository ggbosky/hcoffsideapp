import type { ComposedSegment } from "../visual/compose";
import type { OutputSettings } from "../visual/config";

/** Zvuková stopa k přimíchání (hudba / efekt z audio manifestu, který už má soubor). */
export interface AudioCueInput {
  id: string;
  file: string;
  /** Kde na ose dílu cue leží. */
  start: number;
  end: number;
  gainDb: number;
  fadeInSec: number;
  fadeOutSec: number;
  /** Krátký soubor se opakuje po celou dobu cue (hudba, atmosféra). */
  loop: boolean;
  /** Ztlumit pod mluveným slovem (hudba). */
  ducking: boolean;
}

export interface RenderJob {
  segments: ComposedSegment[];
  /** Vyrenderovaný úsek osy dílu (celý díl, nebo prvních N sekund pro náhled). */
  range: { start: number; end: number };
  output: OutputSettings & { audioBitrate: string };
  audio: {
    /** Dialogová stopa dílu (WAV ze zvukového studia). */
    dialogue: string | null;
    cues: AudioCueInput[];
    ducking: { gainDb: number; regions: { start: number; end: number }[] };
  };
  /** Titulky SRT pro vypínatelnou stopu (časy už posunuté na začátek `range`). */
  subtitlesFile: string | null;
  workDir: string;
  outFile: string;
  onProgress?: (fraction: number, stage: string) => void;
}

export interface RenderOutput {
  file: string;
  frames: number;
  width: number;
  height: number;
  fps: number;
  elapsedSeconds: number;
}

/** Adapter pro střižnu: z poskládaných vrstev a zvuku vyrobí MP4. */
export interface VideoRenderer {
  readonly name: string;
  /** Je renderer připravený (např. nainstalované FFmpeg)? */
  check(): Promise<{ ok: boolean; detail: string }>;
  render(job: RenderJob): Promise<RenderOutput>;
}
