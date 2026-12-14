import { z } from "zod";
import { AspectRatioSchema, EpisodeFormatSchema } from "../domain/format";
import { DistributionAssetSchema, PlatformIdSchema } from "./config";

export const DISTRIBUTION_FILE = "distribution.json";

export const DISTRIBUTION_STATUSES = ["prepared", "scheduled", "published", "skipped"] as const;
export const DistributionStatusSchema = z.enum(DISTRIBUTION_STATUSES);
export type DistributionStatus = z.infer<typeof DistributionStatusSchema>;

export const STATUS_LABEL: Record<DistributionStatus, string> = {
  prepared: "připraveno",
  scheduled: "naplánováno",
  published: "zveřejněno",
  skipped: "vynecháno",
};

/** Texty přizpůsobené platformě. */
export const PlatformTextsSchema = z.object({
  title: z.string().nullable().describe("Název (null = platforma název nemá)"),
  caption: z.string().describe("Popisek / popis videa včetně CTA a hashtagů"),
  hook: z.string().describe("První věta – háček"),
  cta: z.string(),
  hashtags: z.array(z.string()),
  firstComment: z.string().nullable().describe("Připnutý komentář s hlasováním"),
  warnings: z.array(z.string()),
});
export type PlatformTexts = z.infer<typeof PlatformTextsSchema>;

export const DistributionEntrySchema = z.object({
  id: z.string().describe("<episodeId>:<platforma>:<výstup>"),
  episodeId: z.string(),
  episodeNumber: z.number().int(),
  format: EpisodeFormatSchema,
  asset: DistributionAssetSchema,
  platform: PlatformIdSchema,
  aspect: AspectRatioSchema,
  /** Video relativně k OUTPUT_DIR (null = ještě nevyrenderováno). */
  file: z.string().nullable(),
  durationSec: z.number().nullable(),
  /** Výstup je připravený k nahrání (video existuje a splňuje limity platformy). */
  ready: z.boolean(),
  blockers: z.array(z.string()).describe("Proč výstup není připravený"),
  status: DistributionStatusSchema,
  scheduledAt: z.string().nullable(),
  publishedAt: z.string().nullable(),
  url: z.string().nullable(),
  dryRun: z.boolean().nullable().describe("Zveřejnění jen naoko (DRY_RUN) – žádné skutečné nahrání"),
  note: z.string().nullable(),
  texts: PlatformTextsSchema,
  /** Texty uložené ve výstupní složce dílu (relativně k OUTPUT_DIR). */
  textFile: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  history: z.array(z.object({ at: z.string(), status: DistributionStatusSchema, note: z.string() })),
});
export type DistributionEntry = z.infer<typeof DistributionEntrySchema>;

export const DistributionStoreSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().nullable(),
  entries: z.array(DistributionEntrySchema),
});
export type DistributionStore = z.infer<typeof DistributionStoreSchema>;
