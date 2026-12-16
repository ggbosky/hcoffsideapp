import type { EpisodeScript } from "../domain";
import type { AudioConfig } from "./config";

/**
 * Časová osa dílu – čistá funkce nad ZMĚŘENÝMI délkami klipů.
 * Počítá se v celých vzorcích (frames), takže se součty nerozjíždějí zaokrouhlováním
 * a dialogové stopy scén sedí na osu přesně na vzorek.
 *
 *   [úvod vypravěče][pauza] | scéna 1: záběr 1 [lead-in][replika][pauza][replika][tail] | záběr 2 … | … | [pauza][výzva k hlasování]
 *
 * Záběr s dialogem trvá tak dlouho, jak potřebují repliky (min. `minShotSec`;
 * s `respectScriptedShotDuration` aspoň tolik, kolik předepsal scénář).
 * Záběr bez dialogu trvá podle scénáře (`durationSec`).
 */

export interface LineTiming {
  sceneNumber: number;
  shotNumber: number;
  lineIndex: number;
  startFrame: number;
  frames: number;
}
export interface ShotTiming {
  sceneNumber: number;
  shotNumber: number;
  startFrame: number;
  frames: number;
  scriptedSec: number;
  lines: LineTiming[];
}
export interface SceneTiming {
  sceneNumber: number;
  startFrame: number;
  frames: number;
  shots: ShotTiming[];
}
export interface SegmentTiming {
  startFrame: number;
  frames: number;
}
export interface Timeline {
  sampleRate: number;
  intro: SegmentTiming | null;
  scenes: SceneTiming[];
  outro: SegmentTiming | null;
  totalFrames: number;
}

export interface TimelineInput {
  episode: Pick<EpisodeScript, "scenes">;
  sampleRate: number;
  /** Změřené délky replik (ve vzorcích), klíč z `lineKey`. Chybějící replika se přeskočí. */
  lineFrames: ReadonlyMap<string, number>;
  introFrames: number | null;
  outroFrames: number | null;
  settings: AudioConfig["timeline"];
}

export const lineKey = (sceneNumber: number, shotNumber: number, lineIndex: number) => `${sceneNumber}-${shotNumber}-${lineIndex}`;

export function buildTimeline({ episode, sampleRate, lineFrames, introFrames, outroFrames, settings }: TimelineInput): Timeline {
  const f = (sec: number) => Math.round(sec * sampleRate);
  let cursor = 0;

  let intro: SegmentTiming | null = null;
  if (introFrames) {
    intro = { startFrame: 0, frames: introFrames };
    cursor = introFrames + f(settings.introTailSec);
  }

  const scenes: SceneTiming[] = episode.scenes.map((scene) => {
    const sceneStart = cursor;
    const shots: ShotTiming[] = scene.shots.map((shot) => {
      const shotStart = cursor;
      const lines: LineTiming[] = [];
      shot.dialogue.forEach((_, lineIndex) => {
        const frames = lineFrames.get(lineKey(scene.sceneNumber, shot.shotNumber, lineIndex));
        if (frames !== undefined) lines.push({ sceneNumber: scene.sceneNumber, shotNumber: shot.shotNumber, lineIndex, startFrame: 0, frames });
      });

      let frames: number;
      if (lines.length > 0) {
        let lc = shotStart + f(settings.shotLeadInSec);
        lines.forEach((line, i) => {
          line.startFrame = lc;
          lc += line.frames;
          if (i < lines.length - 1) lc += f(settings.pauseBetweenLinesSec);
        });
        const span = lc + f(settings.shotTailSec) - shotStart;
        const min = settings.respectScriptedShotDuration ? Math.max(f(settings.minShotSec), f(shot.durationSec)) : f(settings.minShotSec);
        frames = Math.max(span, min);
      } else {
        frames = f(shot.durationSec);
      }
      cursor += frames;
      return { sceneNumber: scene.sceneNumber, shotNumber: shot.shotNumber, startFrame: shotStart, frames, scriptedSec: shot.durationSec, lines };
    });
    return { sceneNumber: scene.sceneNumber, startFrame: sceneStart, frames: cursor - sceneStart, shots };
  });

  let outro: SegmentTiming | null = null;
  if (outroFrames) {
    outro = { startFrame: cursor + f(settings.outroLeadSec), frames: outroFrames };
    cursor = outro.startFrame + outroFrames;
  }

  return { sampleRate, intro, scenes, outro, totalFrames: cursor };
}

export interface PaddedTimeline {
  settings: AudioConfig["timeline"];
  /** Délka osy se základním nastavením (s). */
  baseSec: number;
  /** Délka osy po případném prodloužení pauz (s). */
  totalSec: number;
  padded: boolean;
  /** Kolik chybí do minima, ani když jsou pauzy nejdelší povolené (0 = minimum splněno). */
  shortBySec: number;
}

/** Nejdelší pauzy, které se při doplňování délky použijí (delší už by byl „mrtvý vzduch“). */
const MAX_PAUSE_BETWEEN_LINES_SEC = 1.2;
const MAX_SHOT_TAIL_SEC = 1.6;

/**
 * Vlastní nahrávka bývá kratší než syntetický hlas se stejným textem. Když by díl vyšel pod
 * povinné minimum, prodlouží se pauzy mezi replikami (a pak dohrání záběrů) – jen tolik, kolik je třeba,
 * a jen do rozumné meze. Čistá funkce nad stejnými vstupy jako `buildTimeline`.
 */
export function padTimelineToMinimum(input: Omit<TimelineInput, "settings"> & { base: AudioConfig["timeline"]; minSec: number }): PaddedTimeline {
  const { base, minSec, ...rest } = input;
  const total = (s: AudioConfig["timeline"]) => buildTimeline({ ...rest, settings: s }).totalFrames / rest.sampleRate;
  const baseSec = total(base);
  if (minSec <= 0 || baseSec >= minSec) return { settings: base, baseSec, totalSec: baseSec, padded: false, shortBySec: 0 };
  const target = minSec + 2; // malá rezerva na zaokrouhlení a ořez
  const solve = (key: "pauseBetweenLinesSec" | "shotTailSec", from: AudioConfig["timeline"], lo: number, hi: number) => {
    let a = lo;
    let b = hi;
    for (let i = 0; i < 30; i++) {
      const mid = (a + b) / 2;
      if (total({ ...from, [key]: mid }) >= target) b = mid;
      else a = mid;
    }
    return Math.ceil(b * 100) / 100;
  };
  let settings = { ...base };
  const maxPause = Math.max(MAX_PAUSE_BETWEEN_LINES_SEC, base.pauseBetweenLinesSec);
  if (total({ ...settings, pauseBetweenLinesSec: maxPause }) >= target) {
    settings.pauseBetweenLinesSec = solve("pauseBetweenLinesSec", settings, base.pauseBetweenLinesSec, maxPause);
  } else {
    settings.pauseBetweenLinesSec = maxPause;
    const maxTail = Math.max(MAX_SHOT_TAIL_SEC, base.shotTailSec);
    settings.shotTailSec = total({ ...settings, shotTailSec: maxTail }) >= target ? solve("shotTailSec", settings, base.shotTailSec, maxTail) : maxTail;
  }
  const totalSec = total(settings);
  return { settings, baseSec, totalSec, padded: true, shortBySec: Math.max(0, minSec - totalSec) };
}
