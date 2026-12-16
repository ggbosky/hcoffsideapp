import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { SeriesApp } from "../app";
import { FORCEABLE_STEPS } from "../automation";
import { AspectRatioSchema, ChallengeMetricSchema, CommunityEventKindSchema, EpisodeFormatSchema, PipelineStageSchema, PollFieldSchema } from "../domain";
import { AppError } from "../shared/errors";
import { DistributionStatusSchema, PlatformIdSchema } from "../distribution";
import { formatEpisodeMarkdown } from "../script-generator";
import { formatEpisodeReport } from "../reporting";
import { raw, Router, type RequestContext } from "./http";

const GenerateBodySchema = z.object({ roundId: z.string().optional(), format: EpisodeFormatSchema.optional() });
const CloseBodySchema = z.object({ format: EpisodeFormatSchema.optional() });
const VideoBodySchema = z.object({
  preview: z.boolean().default(false),
  seconds: z.coerce.number().min(1).max(600).optional(),
  from: z.coerce.number().min(0).optional(),
  format: AspectRatioSchema.optional(),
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
const AssetPackBodySchema = z.object({ maxImages: z.coerce.number().int().min(1).max(40).optional() });
const RecordingQuerySchema = z.object({ minPause: z.coerce.number().min(0.15).max(3).optional() });
/** Odpověď po nahrání nahrávky: zpráva o rozstřihání a souhrn audia (ne celý scénář). */
const recordingResult = (r: { report: unknown; timeline: unknown; audio: unknown }) => ({ report: r.report, timeline: r.timeline, audio: r.audio });
const SimulateBodySchema = z.object({ count: z.coerce.number().int().min(1).max(200).default(10) });
const SnapshotBodySchema = z.object({ note: z.string().max(500).optional() });

// Krok 8: komunitní události
const PollOptionBody = z.object({ label: z.string().max(120).optional(), value: z.string().max(200).optional() });
const CommunityEventBodySchema = z.object({
  kind: CommunityEventKindSchema,
  title: z.string().trim().min(1).max(120),
  description: z.string().max(600).optional(),
  scriptHint: z.string().max(400).optional(),
  priority: z.coerce.number().int().min(1).max(3).optional(),
  targetEpisode: z.coerce.number().int().min(1).nullable().optional(),
  source: z
    .object({ type: z.enum(["viewer", "team"]).optional(), by: z.string().max(64).optional(), platform: z.string().max(32).nullable().optional() })
    .optional(),
  poll: z
    .object({
      question: z.string().max(200),
      field: PollFieldSchema.optional(),
      options: z.array(PollOptionBody).max(12),
      durationHours: z.coerce.number().positive().max(24 * 30).optional(),
      allowSuggestions: z.boolean().optional(),
      minVotes: z.coerce.number().int().min(0).optional(),
    })
    .nullable()
    .optional(),
  challenge: z
    .object({ metric: ChallengeMetricSchema, target: z.coerce.number().positive(), durationHours: z.coerce.number().positive().max(24 * 60).optional(), reward: z.string().max(300) })
    .nullable()
    .optional(),
  trigger: z.object({ milestoneId: z.string().nullable().optional(), treasuryTotal: z.coerce.number().nullable().optional() }).nullable().optional(),
});
const CommunityVoteBodySchema = z.object({ voterId: z.string().trim().min(1).max(64), optionId: z.string().max(8) });
const CommunitySuggestBodySchema = z.object({ by: z.string().trim().min(1).max(64), label: z.string().trim().min(1).max(120), value: z.string().max(200).optional() });
const CommunityCloseBodySchema = z.object({ force: z.boolean().optional() });
const DistributionScheduleBodySchema = z.object({ at: z.string().max(40).optional(), platform: PlatformIdSchema.optional() });
const DistributionPublishBodySchema = z.object({ url: z.string().url().max(500).nullable().optional(), note: z.string().max(500).optional() });
const DistributionNoteBodySchema = z.object({ note: z.string().max(500).optional() });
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
    .post("/api/rounds/:id/close", ({ params, body }) => app.closeRoundAndGenerate({ roundId: params.id!, ...CloseBodySchema.parse(body ?? {}), trigger: UI }))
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
    // Vlastní namluvení: Word scénář → nahrávka (MP3/WAV/M4A) → rozstřihání → audio dílu
    .get("/api/episodes/:id/voiceover.docx", async ({ params }) => {
      const { fileName, data } = await app.voiceoverDocx(params.id!);
      return raw("application/vnd.openxmlformats-officedocument.wordprocessingml.document", data, {
        "content-disposition": `attachment; filename="${fileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      });
    })
    .get("/api/episodes/:id/recording", ({ params }) => app.recordingStatus(params.id!))
    .post("/api/episodes/:id/recording", async ({ params, query, body }) => {
      if (!Buffer.isBuffer(body)) throw new AppError("Pošli soubor s nahrávkou jako tělo požadavku (Content-Type: application/octet-stream).", 400, "recording_missing");
      const minPause = RecordingQuerySchema.parse({ minPause: query.get("minPause") ?? undefined }).minPause;
      return app.uploadRecording(params.id!, body, query.get("filename") ?? "nahravka.mp3", { minPauseSec: minPause, trigger: UI }).then(recordingResult);
    })
    // Balíček obrázků (AI postavy a prostředí) – stav a vygenerování další dávky
    .get("/api/assets/pack", () => app.assetPackStatus().then(({ items, ...rest }) => ({ ...rest, items: items.filter((i) => !i.ready).slice(0, 80) })))
    .post("/api/assets/pack", ({ body }) => app.generateAssetPack(AssetPackBodySchema.parse(body ?? {})).then((r) => ({ generated: r.generated, warnings: r.warnings, status: { ...r.status, items: undefined } })))
    .post("/api/episodes/:id/recording/realign", ({ params, query }) => {
      const minPause = RecordingQuerySchema.parse({ minPause: query.get("minPause") ?? undefined }).minPause ?? 0.45;
      return app.realignRecording(params.id!, { minPauseSec: minPause, trigger: UI }).then(recordingResult);
    })
    .get("/api/episodes/:id/audio-manifest", async ({ params }) => {
      const ep = await app.getEpisode(params.id!);
      if (!ep.audio) throw new AppError(`Díl ${ep.id} zatím nemá audio.`, 404, "audio_missing");
      return JSON.parse(await readFile(path.join(app.config.outputDir, ep.audio.manifestPath), "utf8"));
    })
    .get("/api/episodes/:id/visual-plan", ({ params, query }) => app.planEpisodeVisuals(params.id!, AspectRatioSchema.optional().parse(query.get("format") ?? undefined)))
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

    // Komunita (krok 8): výzvy, hlasování o detailech, speciální zápasy, milníky, nápady diváků
    .get("/api/voters/:id", ({ params }) => app.getVoter(params.id!))
    .get("/api/community", () => app.listCommunity())
    .post("/api/community", ({ body }) => app.createCommunityEvent(CommunityEventBodySchema.parse(body ?? {})))
    .get("/api/community/:id", ({ params }) => app.getCommunityEvent(params.id!))
    .post("/api/community/:id/approve", ({ params, body }) => app.moderateCommunityEvent(params.id!, { approve: true, ...DecisionBodySchema.parse(body ?? {}) }))
    .post("/api/community/:id/reject", ({ params, body }) => app.moderateCommunityEvent(params.id!, { approve: false, ...DecisionBodySchema.parse(body ?? {}) }))
    .post("/api/community/:id/vote", ({ params, body }) => app.voteCommunityPoll(params.id!, CommunityVoteBodySchema.parse(body ?? {})))
    .post("/api/community/:id/suggest", ({ params, body }) => app.suggestCommunityOption(params.id!, CommunitySuggestBodySchema.parse(body ?? {})))
    .post("/api/community/:id/close", ({ params, body }) => app.closeCommunityPoll(params.id!, CommunityCloseBodySchema.parse(body ?? {})))
    .get("/api/library", () => app.libraryPreview())
    .get("/api/analytics", async ({ query }) =>
      query.get("format") === "md" ? raw("text/markdown; charset=utf-8", await app.analyticsMarkdown()) : app.analyticsReport(),
    )

    // Offline české hlasy (Piper): stav a stažení na pozadí
    .get("/api/voices", async () => app.voices())
    .post("/api/voices/install", async () => app.startVoicesInstall())

    // Krok 9: formáty dílů a publikační kalendář (id záznamu „ep-003:tiktok:teaser“ – dvojtečky v cestě jsou v pořádku)
    .get("/api/formats", () => app.formats())
    .get("/api/distribution", async ({ query }) => {
      const filter = {
        episodeId: query.get("episode") || undefined,
        platform: query.get("platform") ? PlatformIdSchema.parse(query.get("platform")) : undefined,
        status: query.get("status") ? DistributionStatusSchema.parse(query.get("status")) : undefined,
      };
      return query.get("format") === "md" ? raw("text/markdown; charset=utf-8", await app.distributionMarkdown(filter)) : app.listDistribution(filter);
    })
    .post("/api/distribution/plan/:episodeId", async ({ params }) => ({ entries: await app.planDistribution(params.episodeId!) }))
    .post("/api/distribution/:id/schedule", async ({ params, body }) => ({ entries: await app.scheduleDistribution(params.id!, DistributionScheduleBodySchema.parse(body ?? {})) }))
    .post("/api/distribution/:id/publish", async ({ params, body }) => ({ entries: await app.publishDistribution(params.id!, DistributionPublishBodySchema.parse(body ?? {})) }))
    .post("/api/distribution/:id/skip", async ({ params, body }) => ({ entries: await app.skipDistribution(params.id!, DistributionNoteBodySchema.parse(body ?? {})) }))
    .post("/api/distribution/:id/unschedule", async ({ params }) => ({ entries: await app.unscheduleDistribution(params.id!) }))

    // Vývoj
    .post("/api/reset", async () => {
      await app.reset({ trigger: UI });
      return { ok: true };
    });
}
