import { z } from "zod";
import { FlagValueSchema, IsoDateSchema, SlugSchema } from "./common";
import { OptionIdSchema, ResolutionMethodSchema } from "./voting";

export const LedgerEntrySchema = z.object({
  at: IsoDateSchema,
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
  threshold: z.number().describe("Zůstatek kasy, při kterém se milník odemkne"),
  reached: z.boolean(),
  reachedAtEpisode: z.number().int().nullable(),
  unlockFlag: z.string().nullable().describe("Příznak světa nastavený na true po dosažení"),
});

export const LocationSchema = z.object({
  id: SlugSchema,
  name: z.string(),
  description: z.string(),
  visualNotes: z.string(),
});

export const DecisionRecordSchema = z.object({
  episode: z.number().int(),
  roundId: z.string(),
  question: z.string(),
  winningOptionId: OptionIdSchema,
  winningLabel: z.string(),
  method: ResolutionMethodSchema,
  totalWeight: z.number().int(),
  decidedAt: IsoDateSchema,
});

export const StoryLogEntrySchema = z.object({
  episode: z.number().int(),
  title: z.string(),
  summary: z.string(),
});

export const SeriesInfoSchema = z.object({
  id: SlugSchema,
  title: z.string(),
  logline: z.string(),
  tone: z.string().describe("Tón a žánr – pokyn pro scenáristu"),
  audience: z.string(),
  language: z.string().describe("Jazyk dialogů, např. 'cs'"),
  targetEpisodeLengthSec: z.number().int().min(30),
});

export const WorldStateSchema = z.object({
  schemaVersion: z.literal(1),
  series: SeriesInfoSchema,
  treasury: z.object({
    balance: z.number(),
    currency: z.string().describe("Název měny, např. 'puky'"),
    ledger: z.array(LedgerEntrySchema),
  }),
  milestones: z.array(MilestoneSchema),
  currentEpisode: z.number().int().min(0).describe("Číslo posledního hotového dílu"),
  locations: z.array(LocationSchema).min(1),
  flags: z.record(z.string(), FlagValueSchema),
  decisionHistory: z.array(DecisionRecordSchema),
  storyLog: z.array(StoryLogEntrySchema),
  activeRoundId: z.string().nullable(),
  updatedAt: IsoDateSchema,
});

export type LedgerEntry = z.infer<typeof LedgerEntrySchema>;
export type Milestone = z.infer<typeof MilestoneSchema>;
export type Location = z.infer<typeof LocationSchema>;
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>;
export type WorldState = z.infer<typeof WorldStateSchema>;
