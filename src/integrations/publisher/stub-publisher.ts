import { writeManifest } from "../manifest";
import type { ProductionContext, PublishResult, Publisher, RenderResult } from "../types";

/**
 * Stub publikace: připraví balíček metadat (titulek, popis, štítky, text výzvy k hlasování).
 * Skutečný publisher (YouTube API, TikTok, web) ho použije pro upload.
 */
export class StubPublisher implements Publisher {
  readonly name = "stub";

  async publish(ctx: ProductionContext, render: RenderResult): Promise<PublishResult> {
    const ep = ctx.episode;
    const vote = ep.nextVote.options.map((o) => `${o.id}) ${o.label}`).join("  |  ");
    const outputRef = await writeManifest(ctx.outputDir, "publish.json", {
      episodeId: ep.id,
      title: `${ctx.world.series.title} – díl ${ep.episodeNumber}: ${ep.title}`,
      description: `${ep.synopsis}\n\nHLASUJTE: ${ep.nextVote.question}\n${vote}`,
      tags: [ctx.world.series.title, "interaktivní seriál", "hlasování", "animace"],
      videoFile: render.videoFile,
      durationSec: render.durationSec,
      scheduledAt: null,
    });
    return { status: "skipped", outputRef, note: "Stub: publikační balíček připraven, nic se nenahrálo.", url: null };
  }
}
