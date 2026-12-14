import { z } from "zod";
import { AssetPathSchema, VoiceProfileSchema } from "./character";
import { CommunityStateSchema } from "./community";
import { FlagValueSchema, IsoDateSchema, SlugSchema } from "./common";
import { OptionIdSchema, ResolutionMethodSchema, RoundOutcomeSchema } from "./voting";

export const CURRENT_SCHEMA_VERSION = 5;

export const LedgerKindSchema = z.enum(["contribution", "boost", "cost", "effect", "adjustment"]);

export const LedgerEntrySchema = z.object({
  at: IsoDateSchema,
  kind: LedgerKindSchema,
  delta: z.number(),
  balanceAfter: z.number(),
  reason: z.string(),
  episode: z.number().int().nullable(),
  refId: z.string().nullable().describe("Např. ID hlasovacího kola"),
});

export const MilestoneSchema = z.object({
  id: SlugSchema,
  title: z.string(),
  description: z.string(),
  threshold: z
    .number()
    .nullable()
    .describe("Odemkne se, když celkem vybrané body (totalRaised) dosáhnou prahu; null = jen rozhodnutím"),
  reached: z.boolean(),
  reachedAtEpisode: z.number().int().nullable(),
  unlockedBy: z.string().nullable().describe("'threshold' nebo 'decision:<roundId>'"),
  unlockFlag: z.string().nullable().describe("Příznak světa nastavený na true po dosažení"),
});

export const LocationSchema = z.object({
  id: SlugSchema,
  name: z.string(),
  description: z.string(),
  visualNotes: z.string(),
  visual: z
    .object({
      background: AssetPathSchema.nullable().describe("Pozadí lokace (16:9) ve vizuální knihovně"),
      variants: z
        .partialRecord(z.enum(["morning", "day", "evening", "night"]), AssetPathSchema)
        .default({})
        .describe("Varianty pozadí podle denní doby (jinak se základní pozadí jen tónuje)"),
      palette: z.array(z.string()).default([]).describe("Hex barvy lokace – pro zástupné pozadí"),
    })
    .default({ background: null, variants: {}, palette: [] }),
});

export const DecisionRecordSchema = z.object({
  episode: z.number().int(),
  roundId: z.string(),
  question: z.string(),
  winningOptionId: OptionIdSchema,
  winningLabel: z.string(),
  method: ResolutionMethodSchema,
  outcome: RoundOutcomeSchema,
  appliedLabel: z.string().describe("Co se skutečně stalo (vítězná volba, nebo nouzové řešení)"),
  cost: z.number(),
  spent: z.number(),
  totalWeight: z.number().int(),
  decidedAt: IsoDateSchema,
});

export const StoryLogEntrySchema = z.object({
  episode: z.number().int(),
  title: z.string(),
  summary: z.string(),
  format: z.enum(["full_episode", "daily_short"]).optional().describe("Formát dílu (krok 9); chybí = hlavní díl"),
});

export const SeriesInfoSchema = z.object({
  id: SlugSchema,
  title: z.string(),
  logline: z.string(),
  tone: z.string().describe("Tón a žánr – pokyn pro scenáristu"),
  audience: z.string(),
  language: z.string().describe("Jazyk dialogů, např. 'cs'"),
  targetEpisodeLengthSec: z.number().int().min(30),
  narrator: z
    .object({
      name: z.string(),
      voice: VoiceProfileSchema,
    })
    .describe("Vypravěč – úvod a výzva k hlasování na konci dílu"),
});

export const WorldStateSchema = z.object({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  series: SeriesInfoSchema,
  treasury: z.object({
    balance: z.number(),
    currency: z.string().describe("Název měny, např. 'puků'"),
    totalRaised: z.number().describe("Celkem vybráno od komunity (příspěvky, posílení, příjmy)"),
    totalSpent: z.number().describe("Celkem utraceno na rozhodnutí"),
    ledger: z.array(LedgerEntrySchema),
  }),
  milestones: z.array(MilestoneSchema),
  currentEpisode: z.number().int().min(0).describe("Číslo posledního hotového dílu"),
  locations: z.array(LocationSchema).min(1),
  flags: z.record(z.string(), FlagValueSchema),
  decisionHistory: z.array(DecisionRecordSchema),
  storyLog: z.array(StoryLogEntrySchema),
  activeRoundId: z.string().nullable(),
  community: CommunityStateSchema.default({ events: [], libraryUsage: [] }).describe(
    "Komunitní události, nápady diváků a použití katalogu nápadů (krok 8)",
  ),
  updatedAt: IsoDateSchema,
});

export type LedgerKind = z.infer<typeof LedgerKindSchema>;
export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;
export type Milestone = z.infer<typeof MilestoneSchema>;
export type Location = z.infer<typeof LocationSchema>;
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
export type WorldState = z.infer<typeof WorldStateSchema>;
