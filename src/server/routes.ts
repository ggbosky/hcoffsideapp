import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SeriesApp } from "../app";
import { FORCEABLE_STEPS } from "../automation";
import { PipelineStageSchema } from "../domain";
import { AppError } from "../shared/errors";
import { formatEpisodeMarkdown } from "../script-generator";
import { raw, Router } from "./http";

const GenerateBodySchema = z.object({ roundId: z.string().optional() });
const VideoBodySchema = z.object({
  preview: z.boolean().default(false),
  seconds: z.coerce.number().min(1).max(600).optional(),
  from: z.coerce.number().min(0).optional(),
});
const RunBodySchema = z.object({
  episodeId: z.string().optional(),
  closeNow: z.boolean().optional(),
  until: PipelineStageSchema.optional(),
  force: z.array(z.enum(FORCEABLE_STEPS)).optional(),
  retry: z.boolean().optional(),
});
const DecisionBodySchema = z.object({ by: z.string().max(80).optional(), note: z.string().max(1000).nullable().optional() });
const PublishBodySchema = z.object({ dryRun: z.boolean().optional() });
const UI = "ui";
const SimulateBodySchema = z.object({ count: z.coerce.number().int().min(1).max(200).default(10) });

export function buildRouter(app: SeriesApp): Router {
  return new Router()
    .get("/api/health", async () => ({ ok: true, generator: app.generator.mode }))
    .get("/api/state", () => app.snapshot())
    .get("/api/characters", () => app.getCharacters())
    .get("/api/economy", async () => app.config.economy)

    // Hlasování
    .get("/api/rounds", () => app.listRounds())
    .get("/api/rounds/:id", ({ params }) => app.getRound(params.id!))
    .post("/api/rounds", ({ body }) => app.openRound(body as never))
    .post("/api/rounds/:id/votes", ({ params, body }) => app.castVote(params.id!, body as never))
    .get("/api/rounds/:id/preview", ({ params }) => app.previewRound(params.id!))
    .post("/api/rounds/:id/interactions", ({ params, body }) => app.recordInteraction(params.id!, body as never))
    // Uzavření kola = vyhodnocení + díl + navazující kolo (jedna atomická operace)
    .post("/api/rounds/:id/close", ({ params }) => app.closeRoundAndGenerate({ roundId: params.id!, trigger: UI }))
    .post("/api/rounds/:id/simulate", ({ params, body }) =>
      app.simulateVotes(params.id!, SimulateBodySchema.parse(body).count),
    )

    // Díly
    .get("/api/episodes", () => app.listEpisodes())
    .get("/api/episodes/:id", ({ params }) => app.getEpisode(params.id!))
    .get("/api/episodes/:id/markdown", async ({ params }) => {
      const [ep, world, characters] = await Promise.all([
        app.getEpisode(params.id!),
        app.ctx.repo.getWorld(),
        app.getCharacters(),
      ]);
      return raw("text/markdown; charset=utf-8", formatEpisodeMarkdown(ep, world, characters));
    })
    .post("/api/episodes/generate", ({ body }) => app.closeRoundAndGenerate({ ...GenerateBodySchema.parse(body ?? {}), trigger: UI }))
    .post("/api/episodes/:id/audio", ({ params }) => app.generateEpisodeAudio(params.id!, { trigger: UI }))
    .get("/api/episodes/:id/audio-manifest", async ({ params }) => {
      const ep = await app.getEpisode(params.id!);
      if (!ep.audio) throw new AppError(`Díl ${ep.id} zatím nemá audio.`, 404, "audio_missing");
      return JSON.parse(await readFile(path.join(app.config.outputDir, ep.audio.manifestPath), "utf8"));
    })
    .get("/api/episodes/:id/visual-plan", ({ params }) => app.planEpisodeVisuals(params.id!))
    .post("/api/episodes/:id/video", ({ params, body }) => app.renderEpisodeVideo(params.id!, { ...VideoBodySchema.parse(body ?? {}), trigger: UI }))

    // Automatizace a publikace (krok 5)
    .get("/api/pipeline", () => app.pipelineStatus())
    .post("/api/pipeline/run", ({ body }) => app.runPipeline({ ...RunBodySchema.parse(body ?? {}), trigger: UI }))
    .get("/api/episodes/:id/pipeline", ({ params }) => app.pipelineView(params.id!))
    .get("/api/episodes/:id/package", ({ params }) => app.getPublicationPackage(params.id!))
    .post("/api/episodes/:id/package", ({ params }) => app.preparePublication(params.id!, { trigger: UI }))
    .post("/api/episodes/:id/approve", ({ params, body }) => app.approveEpisode(params.id!, { ...DecisionBodySchema.parse(body ?? {}), trigger: UI }))
    .post("/api/episodes/:id/reject", ({ params, body }) => app.rejectEpisode(params.id!, { ...DecisionBodySchema.parse(body ?? {}), trigger: UI }))
    .post("/api/episodes/:id/publish", ({ params, body }) =>
      app.publishEpisode(params.id!, { forceDryRun: PublishBodySchema.parse(body ?? {}).dryRun, trigger: UI }),
    )
    .post("/api/episodes/:id/retry", ({ params }) => app.retryEpisode(params.id!, { trigger: UI }))
    // Zkratka z kroku 4: celá produkce jednoho dílu = run-pipeline <id>
    .post("/api/episodes/:id/produce", ({ params }) => app.produceEpisode(params.id!, { trigger: UI }))

    // Komunita
    .get("/api/voters/:id", ({ params }) => app.getVoter(params.id!))

    // Vývoj
    .post("/api/reset", async () => {
      await app.reset();
      return { ok: true };
    });
}
