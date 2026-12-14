import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SeriesApp } from "../app";
import { FORCEABLE_STEPS } from "../automation";
import { PipelineStageSchema } from "../domain";
import { AppError } from "../shared/errors";
import { formatEpisodeMarkdown } from "../script-generator";
import { formatEpisodeReport } from "../reporting";
import { raw, Router, type RequestContext } from "./http";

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
const ClipsBodySchema = z.object({ force: z.boolean().optional() });
const Counts = z.record(z.string(), z.coerce.number().int().min(0));
const ManualIngestBodySchema = z.object({
  source: z.string().trim().min(1).max(32).default("manual"),
  votes: Counts.optional(),
  interactions: Counts.optional(),
  mode: z.enum(["cumulative", "delta"]).optional(),
  note: z.string().max(500).optional(),
  by: z.string().max(80).optional(),
});

/** Porovnání tokenu v konstantním čase (bez závislosti na node:crypto). */
function sameToken(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
const header = (h: RequestContext["headers"], name: string) => {
  const v = h?.[name];
  return Array.isArray(v) ? v[0] : v;
};
const SimulateBodySchema = z.object({ count: z.coerce.number().int().min(1).max(200).default(10) });
const SnapshotBodySchema = z.object({ note: z.string().max(500).optional() });
const RollbackBodySchema = z.object({ force: z.boolean().optional() });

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
    // Import hlasů a interakcí z reálného světa (krok 6)
    .get("/api/rounds/:id/ingest", async ({ params }) => {
      const round = await app.getRound(params.id!);
      return { roundId: round.id, status: round.status, external: round.external ?? [], sources: (await app.snapshot()).ingestion.sources };
    })
    .post("/api/rounds/:id/ingest", ({ params, body }) => app.ingestManual({ ...ManualIngestBodySchema.parse(body ?? {}), roundId: params.id! }))
    .post("/api/ingest/webhook", async ({ body, headers, query }) => {
      const token = app.config.ingest.webhookToken;
      if (!token) throw new AppError("Webhook je vypnutý – nastav INGEST_WEBHOOK_TOKEN.", 403, "webhook_disabled");
      const given = header(headers, "x-ingest-token") ?? header(headers, "authorization")?.replace(/^Bearer\s+/i, "");
      if (!given || !sameToken(given, token)) throw new AppError("Neplatný nebo chybějící X-Ingest-Token.", 401, "unauthorized");
      const results = await app.ingestPayload(body, { source: query.get("source") ?? undefined, roundId: query.get("round") ?? undefined });
      return { ok: true, results };
    })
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

    // Tempo, klipy a přehled dílu (krok 6)
    .get("/api/episodes/:id/pacing", async ({ params, query }) =>
      query.get("cached") === "1" ? ((await app.readPacingReport(params.id!)) ?? app.checkPacing(params.id!)) : app.checkPacing(params.id!),
    )
    .post("/api/episodes/:id/pacing/fix", ({ params }) => app.fixPacing(params.id!))
    .get("/api/episodes/:id/clips", async ({ params }) => ({ manifest: await app.readClips(params.id!), plan: await app.planClips(params.id!) }))
    .post("/api/episodes/:id/clips", ({ params, body }) => app.generateClips(params.id!, ClipsBodySchema.parse(body ?? {})))
    .get("/api/episodes/:id/report", async ({ params, query }) => {
      if (query.get("format") === "md") {
        return raw("text/markdown; charset=utf-8", formatEpisodeReport(await app.episodeReport(params.id!)));
      }
      return app.episodeReport(params.id!);
    })
    .post("/api/episodes/:id/report", async ({ params }) => (await app.writeEpisodeReport(params.id!)).report)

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

    // Provoz (krok 7): rozpočet, zálohy stavu a návrat zpět, kontrola kvality
    .get("/api/budget", () => app.budgetStatus())
    .get("/api/snapshots", () => app.listSnapshots())
    .post("/api/snapshots", ({ body }) => app.createSnapshot({ ...SnapshotBodySchema.parse(body ?? {}), trigger: UI }))
    .get("/api/snapshots/:id/diff", ({ params }) => app.previewRollback(params.id!))
    .post("/api/snapshots/:id/rollback", ({ params, body }) => app.rollback(params.id!, { ...RollbackBodySchema.parse(body ?? {}), trigger: UI }))
    .get("/api/episodes/:id/quality-gate", async ({ params }) => {
      const ep = await app.getEpisode(params.id!);
      return ep.qualityGate ?? { video: null, package: null };
    })
    .post("/api/episodes/:id/quality-gate", ({ params }) => app.runQualityGate(params.id!))

    // Komunita
    .get("/api/voters/:id", ({ params }) => app.getVoter(params.id!))

    // Vývoj
    .post("/api/reset", async () => {
      await app.reset({ trigger: UI });
      return { ok: true };
    });
}
