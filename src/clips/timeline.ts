import type { AudioConfig } from "../audio";
import type { Character, EpisodeScript, WorldState } from "../domain";
import { episodeTimeline, wordCount, type EpisodeTimeline } from "../pacing";

export interface ClipTimingOptions {
  charsPerSecond: number;
  audio: Pick<AudioConfig, "timeline" | "narration">;
}

/**
 * Časová osa pro výběr klipů: přesná ze zvukového studia; bez audia odhad z textu
 * (stejný jako kontrola tempa), a bez nastavení odhadu jen podle `durationSec` záběrů.
 */
export function clipTimeline(episode: EpisodeScript, characters: Character[], world: Pick<WorldState, "series">, timing: ClipTimingOptions | null): EpisodeTimeline {
  if (episode.audio || timing) {
    return episodeTimeline(episode, {
      charsPerSecond: timing?.charsPerSecond ?? 14,
      audio: timing?.audio ?? { timeline: ZERO_TIMELINE, narration: NO_NARRATION },
      characters,
      world,
    });
  }
  let cursor = 0;
  const scenes = episode.scenes.map((scene) => {
    const start = cursor;
    const shots = scene.shots.map((shot) => {
      const s = cursor;
      const per = shot.dialogue.length ? shot.durationSec / shot.dialogue.length : 0;
      cursor += shot.durationSec;
      return {
        sceneNumber: scene.sceneNumber,
        shotNumber: shot.shotNumber,
        shotType: shot.shotType,
        cast: [...new Set([...shot.characters, ...shot.dialogue.map((d) => d.characterId)])],
        action: shot.action,
        start: s,
        duration: shot.durationSec,
        lines: shot.dialogue.map((d, lineIndex) => ({
          sceneNumber: scene.sceneNumber,
          shotNumber: shot.shotNumber,
          lineIndex,
          characterId: d.characterId,
          text: d.text,
          words: wordCount(d.text),
          start: s + per * lineIndex,
          duration: per,
        })),
      };
    });
    return { sceneNumber: scene.sceneNumber, locationId: scene.locationId, start, duration: cursor - start, shots };
  });
  return { measured: false, total: cursor, intro: null, outro: null, scenes };
}

const ZERO_TIMELINE: AudioConfig["timeline"] = {
  pauseBetweenLinesSec: 0.3,
  shotLeadInSec: 0.2,
  shotTailSec: 0.4,
  minShotSec: 1.5,
  respectScriptedShotDuration: false,
  introTailSec: 0.8,
  outroLeadSec: 0.8,
};
const NO_NARRATION: AudioConfig["narration"] = { intro: false, outro: false, introTemplate: "", pilotIntroTemplate: "", outroTemplate: "", promoSentence: "", shortIntroTemplate: "", shortOutroTemplate: "", recapTemplate: "" };
