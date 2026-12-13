import { z } from "zod";
import { IsoDateSchema } from "./common";

/*
 * Stav běhu produkce jednoho dílu (Job & Run State).
 *
 *   draft → voting_closed → script_ready → audio_ready → video_ready → awaiting_approval → approved → published
 *                                          (kterýkoli krok) ──► failed {krok, důvod}
 *
 * Fáze se ODVOZUJE z toho, co skutečně existuje (díl, audio, video, balíček, schválení, publikace),
 * takže je pravdivá bez ohledu na to, odkud byl krok spuštěn (CLI, dashboard, plánovač).
 * V záznamu běhu (PipelineRun) se ukládá jen to, co z výstupů vyčíst nejde:
 * pokusy a chyby kroků, schválení, publikace a historie.
 */

export const PipelineStageSchema = z.enum([
  "draft",
  "voting_closed",
  "script_ready",
  "audio_ready",
  "video_ready",
  "awaiting_approval",
  "approved",
  "published",
  "failed",
]);

/** Kroky pipeline v pořadí. Každý krok je idempotentní – hotový krok se přeskočí. */
export const PIPELINE_STEPS = ["close_voting", "script", "audio", "video", "package", "approval", "publish"] as const;
export const PipelineStepSchema = z.enum(PIPELINE_STEPS);

export const StepAttemptSchema = z.object({
  status: z.enum(["running", "done", "failed"]),
  attempts: z.number().int().min(0).describe("Kolikrát se krok spustil"),
  /** Pokusy od posledního úspěchu – plánovač po `maxAttempts` neúspěších přestane krok sám opakovat. */
  consecutiveFailures: z.number().int().min(0),
  startedAt: IsoDateSchema.nullable(),
  finishedAt: IsoDateSchema.nullable(),
  note: z.string().nullable(),
});

export const PipelineFailureSchema = z.object({
  step: PipelineStepSchema,
  reason: z.string(),
  code: z.string().nullable().describe("Strojově čitelný kód chyby (např. renderer_unavailable)"),
  at: IsoDateSchema,
  attempt: z.number().int(),
});

export const ApprovalSchema = z.object({
  status: z.enum(["approved", "rejected"]),
  by: z.string(),
  note: z.string().nullable(),
  at: IsoDateSchema,
  /** Schválení platí jen pro konkrétní balíček – nové video / metadata = nové schválení. */
  packageFingerprint: z.string(),
});

export const PublicationSchema = z.object({
  publisher: z.string().describe("dry-run | youtube"),
  dryRun: z.boolean().describe("true = nic se nenahrálo, jen se uložil balíček a záznam, co by se odeslalo"),
  at: IsoDateSchema,
  packageFingerprint: z.string(),
  url: z.string().nullable(),
  externalId: z.string().nullable().describe("Např. ID videa na YouTube"),
  receiptPath: z.string().nullable().describe("Záznam publikace relativně k OUTPUT_DIR"),
  note: z.string(),
});

export const RunEventSchema = z.object({
  at: IsoDateSchema,
  step: PipelineStepSchema.nullable(),
  event: z.enum(["started", "done", "skipped", "failed", "approved", "rejected", "published", "invalidated"]),
  note: z.string(),
  /** Kdo/co krok spustil: cli, ui, scheduler, ci… */
  trigger: z.string().nullable(),
});

export const PipelineRunSchema = z.object({
  id: z.string().describe("run-ep-002"),
  episodeNumber: z.number().int().min(1),
  episodeId: z.string().nullable(),
  roundId: z.string().nullable().describe("Hlasování, ze kterého díl vzniká"),
  stage: PipelineStageSchema.describe("Poslední uložená (odvozená) fáze – pro přehled bez přepočtu"),
  steps: z.partialRecord(PipelineStepSchema, StepAttemptSchema).default({}),
  failure: PipelineFailureSchema.nullable(),
  approval: ApprovalSchema.nullable(),
  publication: PublicationSchema.nullable(),
  history: z.array(RunEventSchema),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});
export const PipelineRunListSchema = z.array(PipelineRunSchema);

export type PipelineStage = z.infer<typeof PipelineStageSchema>;
export type PipelineStep = z.infer<typeof PipelineStepSchema>;
export type StepAttempt = z.infer<typeof StepAttemptSchema>;
export type PipelineFailure = z.infer<typeof PipelineFailureSchema>;
export type Approval = z.infer<typeof ApprovalSchema>;
export type Publication = z.infer<typeof PublicationSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
export type PipelineRun = z.infer<typeof PipelineRunSchema>;
