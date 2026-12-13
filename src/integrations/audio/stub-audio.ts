import { writeManifest } from "../manifest";
import type { AudioCue, AudioProvider, AudioResult, ProductionContext } from "../types";

/** Odhad délky repliky: ~14 znaků za sekundu + krátká pauza. */
const estimateSeconds = (text: string) => Math.round((text.length / 14 + 0.4) * 10) / 10;

/**
 * Stub TTS: vytvoří "cue sheet" – seznam replik s hlasovým profilem postavy a odhadem délky.
 * Skutečný provider (např. ElevenLabs) implementuje stejné rozhraní a vyplní `audioFile`.
 */
export class StubAudioProvider implements AudioProvider {
  readonly name = "stub";

  async synthesizeEpisode(ctx: ProductionContext): Promise<AudioResult> {
    const cues: AudioCue[] = [];
    for (const scene of ctx.episode.scenes) {
      for (const shot of scene.shots) {
        shot.dialogue.forEach((line, lineIndex) => {
          const character = ctx.characters.find((c) => c.id === line.characterId);
          cues.push({
            sceneNumber: scene.sceneNumber,
            shotNumber: shot.shotNumber,
            lineIndex,
            characterId: line.characterId,
            text: line.text,
            emotion: line.emotion,
            delivery: line.delivery,
            voice: character?.voice ?? null,
            estimatedDurationSec: estimateSeconds(line.text),
            audioFile: null,
          });
        });
      }
    }
    const outputRef = await writeManifest(ctx.outputDir, "audio-cues.json", { episodeId: ctx.episode.id, cues });
    return { status: "skipped", outputRef, note: `Stub: ${cues.length} replik připraveno pro TTS.`, cues };
  }
}
