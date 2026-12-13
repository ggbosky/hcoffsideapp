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
