import { writeManifest } from "../manifest";
import type { AudioResult, ProductionContext, RenderResult, Renderer, VisualResult } from "../types";

/**
 * Stub renderer: z audio manifestu (přesné časy záběrů a replik) a vizuálních podkladů
 * sestaví časovou osu (EDL). Skutečný renderer (FFmpeg/Remotion) z ní složí video.
 */
export class StubRenderer implements Renderer {
  readonly name = "stub";

  async render(ctx: ProductionContext, audio: AudioResult, visual: VisualResult): Promise<RenderResult> {
    const m = audio.manifest;
    const timeline = m.shots.map((shot) => {
      const v = visual.shots.find((s) => s.sceneNumber === shot.sceneNumber && s.shotNumber === shot.shotNumber);
      return {
        start: shot.startTimeSeconds,
        end: shot.endTimeSeconds,
        duration: shot.durationSeconds,
        scene: shot.sceneNumber,
        shot: shot.shotNumber,
        image: v?.imageFile ?? null,
        clip: v?.clipFile ?? null,
        dialogue: m.tracks.dialogue
          .filter((d) => d.sceneNumber === shot.sceneNumber && d.shotNumber === shot.shotNumber)
          .map((d) => ({ characterId: d.characterId, start: d.startTimeSeconds, end: d.endTimeSeconds, file: d.audioFilePath })),
      };
    });
    const outputRef = await writeManifest(ctx.outputDir, "timeline.json", {
      episodeId: ctx.episode.id,
      durationSec: m.totalDurationSeconds,
      audioManifest: "audio-manifest.json",
      dialogueTrack: m.fullMixPath,
      timeline,
    });
    return {
      status: "skipped",
      outputRef,
      note: "Stub: časová osa podle audia připravena, video se nerenderovalo.",
      videoFile: null,
      durationSec: m.totalDurationSeconds,
    };
  }
}
