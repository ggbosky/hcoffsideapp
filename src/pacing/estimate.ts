import { cleanTextForTts, narrationTexts, type AudioConfig } from "../audio";
import type { Character, EpisodeScript, ShotType, WorldState } from "../domain";

/*
 * Časová osa dílu pro kontrolu tempa:
 *  - díl s audiem → přesné časy ze zvukového studia (krok 3),
 *  - díl bez audia → odhad z textu replik stejnými pravidly jako časová osa studia
 *    (náběh záběru, pauzy mezi replikami, dojezd, minimální délka záběru, úvod a výzva vypravěče).
 * Díky tomu jde délku a tempo zkontrolovat PŘED namlouváním a renderem.
 */

export interface TimedLine {
  sceneNumber: number;
  shotNumber: number;
  lineIndex: number;
  characterId: string;
  text: string;
  words: number;
  start: number;
  duration: number;
}

export interface TimedShot {
  sceneNumber: number;
  shotNumber: number;
  shotType: ShotType;
  cast: string[];
  action: string;
  start: number;
  duration: number;
  lines: TimedLine[];
}

export interface TimedScene {
  sceneNumber: number;
  locationId: string;
  start: number;
  duration: number;
  shots: TimedShot[];
}

export interface EpisodeTimeline {
  /** true = časy ze zvukového studia, false = odhad z textu. */
  measured: boolean;
  total: number;
  intro: { start: number; duration: number } | null;
  outro: { start: number; duration: number } | null;
  scenes: TimedScene[];
}

export interface EstimateOptions {
  charsPerSecond: number;
  audio: Pick<AudioConfig, "timeline" | "narration">;
  characters: Character[];
  world: Pick<WorldState, "series">;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export const wordCount = (text: string) => cleanTextForTts(text).split(/\s+/).filter(Boolean).length;

/** Odhad délky repliky – stejný vzorec jako mock TTS (znaky / rychlost řeči + nádech). */
export function estimateSpeechSec(text: string, charsPerSecond: number, speed = 1): number {
  const chars = cleanTextForTts(text).length;
  if (chars === 0) return 0;
  return Math.max(0.6, chars / (charsPerSecond * (speed || 1)) + 0.25);
}

const speedOf = (characters: Character[], id: string) => characters.find((c) => c.id === id)?.voice.speed ?? 1;

/** Odhadnutá délka záběru (bez audia) – pravidla časové osy studia. */
export function estimateShotSec(
  shot: { durationSec: number; dialogue: { characterId: string; text: string }[] },
  opts: { charsPerSecond: number; audio: Pick<AudioConfig, "timeline">; characters: Character[] },
): number {
  const t = opts.audio.timeline;
  const lines = shot.dialogue.map((d) => estimateSpeechSec(d.text, opts.charsPerSecond, speedOf(opts.characters, d.characterId))).filter((s) => s > 0);
  if (!lines.length) return shot.durationSec;
  const span = t.shotLeadInSec + lines.reduce((a, b) => a + b, 0) + t.pauseBetweenLinesSec * (lines.length - 1) + t.shotTailSec;
  const min = t.respectScriptedShotDuration ? Math.max(t.minShotSec, shot.durationSec) : t.minShotSec;
  return Math.max(span, min);
}

/** Časová osa dílu: změřená (je-li audio), jinak odhadnutá. */
export function episodeTimeline(episode: EpisodeScript, opts: EstimateOptions): EpisodeTimeline {
  const measured =
    Boolean(episode.audio) &&
    episode.scenes.every(
      (s) => s.startTimeSeconds !== undefined && s.durationSeconds !== undefined && s.shots.every((sh) => sh.startTimeSeconds !== undefined && sh.endTimeSeconds !== undefined),
    );
  return measured ? measuredTimeline(episode) : estimatedTimeline(episode, opts);
}

function castOf(shot: { characters: string[]; dialogue: { characterId: string }[] }) {
  return [...new Set([...shot.characters, ...shot.dialogue.map((d) => d.characterId)])];
}

function measuredTimeline(episode: EpisodeScript): EpisodeTimeline {
  const audio = episode.audio!;
  const scenes = [...episode.scenes]
    .sort((a, b) => a.startTimeSeconds! - b.startTimeSeconds!)
    .map((scene) => ({
      sceneNumber: scene.sceneNumber,
      locationId: scene.locationId,
      start: scene.startTimeSeconds!,
      duration: scene.durationSeconds!,
      shots: scene.shots.map((shot) => ({
        sceneNumber: scene.sceneNumber,
        shotNumber: shot.shotNumber,
        shotType: shot.shotType,
        cast: castOf(shot),
        action: shot.action,
        start: shot.startTimeSeconds!,
        duration: r3(shot.endTimeSeconds! - shot.startTimeSeconds!),
        lines: shot.dialogue
          .map((d, lineIndex) => ({ d, lineIndex }))
          .filter(({ d }) => d.startTimeSeconds !== undefined && d.durationSeconds !== undefined)
          .map(({ d, lineIndex }) => ({
            sceneNumber: scene.sceneNumber,
            shotNumber: shot.shotNumber,
            lineIndex,
            characterId: d.characterId,
            text: d.text,
            words: wordCount(d.text),
            start: d.startTimeSeconds!,
            duration: d.durationSeconds!,
          })),
      })),
    }));
  const seg = (kind: "intro" | "outro") => {
    const n = audio.narration.find((x) => x.kind === kind);
    return n ? { start: n.startTimeSeconds, duration: n.durationSeconds } : null;
  };
  return { measured: true, total: audio.totalDurationSeconds, intro: seg("intro"), outro: seg("outro"), scenes };
}

function estimatedTimeline(episode: EpisodeScript, opts: EstimateOptions): EpisodeTimeline {
  const t = opts.audio.timeline;
  const narration = narrationTexts(episode, opts.world, opts.audio);
  const narratorSpeed = opts.world.series.narrator?.voice.speed ?? 1;
  let cursor = 0;
  let intro: EpisodeTimeline["intro"] = null;
  if (narration.intro) {
    intro = { start: 0, duration: r3(estimateSpeechSec(narration.intro, opts.charsPerSecond, narratorSpeed)) };
    cursor = intro.duration + t.introTailSec;
  }
  const scenes: TimedScene[] = episode.scenes.map((scene) => {
    const sceneStart = cursor;
    const shots: TimedShot[] = scene.shots.map((shot) => {
      const shotStart = cursor;
      let lc = shotStart + t.shotLeadInSec;
      const lines: TimedLine[] = [];
      shot.dialogue.forEach((d, lineIndex) => {
        const duration = estimateSpeechSec(d.text, opts.charsPerSecond, speedOf(opts.characters, d.characterId));
        if (duration <= 0) return;
        if (lines.length) lc += t.pauseBetweenLinesSec;
        lines.push({ sceneNumber: scene.sceneNumber, shotNumber: shot.shotNumber, lineIndex, characterId: d.characterId, text: d.text, words: wordCount(d.text), start: r3(lc), duration: r3(duration) });
        lc += duration;
      });
      const duration = estimateShotSec(shot, opts);
      cursor += duration;
      return { sceneNumber: scene.sceneNumber, shotNumber: shot.shotNumber, shotType: shot.shotType, cast: castOf(shot), action: shot.action, start: r3(shotStart), duration: r3(duration), lines };
    });
    return { sceneNumber: scene.sceneNumber, locationId: scene.locationId, start: r3(sceneStart), duration: r3(cursor - sceneStart), shots };
  });
  let outro: EpisodeTimeline["outro"] = null;
  if (narration.outro) {
    outro = { start: r3(cursor + t.outroLeadSec), duration: r3(estimateSpeechSec(narration.outro, opts.charsPerSecond, narratorSpeed)) };
    cursor = outro.start + outro.duration;
  }
  return { measured: false, total: r3(cursor), intro, outro, scenes };
}
