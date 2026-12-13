import { writeManifest } from "../manifest";
import type { AudioResult, ProductionContext, RenderResult, Renderer, VisualResult } from "../types";

/**
 * Stub renderer: sestaví časovou osu (EDL) – kdy začíná který záběr a které repliky v něm zazní.
 * Skutečný renderer (např. FFmpeg/Remotion) z ní složí video.
 */
export class StubRenderer implements Renderer {
  readonly name = "stub";

  async render(ctx: ProductionContext, audio: AudioResult, visual: VisualResult): Promise<RenderResult> {
    let cursor = 0;
    const timeline = visual.shots.map((shot) => {
      const cues = audio.cues.filter((c) => c.sceneNumber === shot.sceneNumber && c.shotNumber === shot.shotNumber);
      const speech = cues.reduce((s, c) => s + c.estimatedDurationSec, 0);
      const duration = Math.max(shot.durationSec, speech);
      const entry = {
        start: Math.round(cursor * 10) / 10,
        duration,
        scene: shot.sceneNumber,
        shot: shot.shotNumber,
        image: shot.imageFile,
        clip: shot.clipFile,
        audio: cues.map((c) => ({ characterId: c.characterId, text: c.text, file: c.audioFile })),
      };
      cursor += duration;
      return entry;
    });
    const outputRef = await writeManifest(ctx.outputDir, "timeline.json", {
      episodeId: ctx.episode.id,
      durationSec: Math.round(cursor * 10) / 10,
      timeline,
    });
    return { status: "skipped", outputRef, note: "Stub: časová osa připravena, video se nerenderovalo.", videoFile: null, durationSec: cursor };
  }
}
