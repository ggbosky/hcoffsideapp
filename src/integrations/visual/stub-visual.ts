import { writeManifest } from "../manifest";
import type { ProductionContext, ShotVisual, VisualProvider, VisualResult } from "../types";

/**
 * Stub generování obrazu: z každého záběru sestaví image/video prompt
 * (vizuální poznámky + popis lokace + vzhled postav). Skutečný provider vyplní imageFile/clipFile.
 */
export class StubVisualProvider implements VisualProvider {
  readonly name = "stub";

  async generateShots(ctx: ProductionContext): Promise<VisualResult> {
    const style = `2D animovaný seriál, ${ctx.world.series.tone}`;
    const shots: ShotVisual[] = [];
    for (const scene of ctx.episode.scenes) {
      const location = ctx.world.locations.find((l) => l.id === scene.locationId);
      for (const shot of scene.shots) {
        const chars = shot.characters
          .map((id) => ctx.characters.find((c) => c.id === id))
          .filter((c) => c !== undefined);
        const prompt = [
          `${shot.shotType} shot, ${scene.timeOfDay}`,
          location ? `${location.name}: ${location.visualNotes}` : scene.locationId,
          ...chars.map((c) => `${c.name}: ${c.visual.styleNotes}`),
          `Akce: ${shot.action}`,
          shot.visualNotes,
          style,
        ].join(". ");
        shots.push({
          sceneNumber: scene.sceneNumber,
          shotNumber: shot.shotNumber,
          prompt,
          negativePrompt: "text, watermark, deformované ruce, realistická fotografie",
          referenceImages: chars.flatMap((c) => c.visual.referenceImages),
          // Po namluvení platí přesná délka záběru z časové osy audia.
          durationSec:
            shot.startTimeSeconds !== undefined && shot.endTimeSeconds !== undefined
              ? Math.round((shot.endTimeSeconds - shot.startTimeSeconds) * 1000) / 1000
              : shot.durationSec,
          imageFile: null,
          clipFile: null,
        });
      }
    }
    const outputRef = await writeManifest(ctx.outputDir, "visual-prompts.json", { episodeId: ctx.episode.id, shots });
    return { status: "skipped", outputRef, note: `Stub: ${shots.length} promptů pro záběry.`, shots };
  }
}
