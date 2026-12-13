import { z } from "zod";
import { FlagValueSchema, IsoDateSchema, SlugSchema } from "./common";
import { OptionIdSchema, ResolutionMethodSchema, RoundOutcomeSchema, VoteOptionSchema } from "./voting";

export const ShotTypeSchema = z.enum([
  "establishing",
  "wide",
  "medium",
  "close-up",
  "extreme-close-up",
  "over-the-shoulder",
  "pov",
  "insert",
]);

export const TimeOfDaySchema = z.enum(["morning", "day", "evening", "night"]);

export const DialogueLineSchema = z.object({
  characterId: SlugSchema,
  text: z.string(),
  emotion: z.string(),
  delivery: z.string().describe("Pokyn pro hlas/TTS: tempo, hlasitost, intonace"),
});

export const CharacterEmotionSchema = z.object({
  characterId: SlugSchema,
  emotion: z.string(),
});

export const ShotSchema = z.object({
  shotNumber: z.number().int().min(1),
  shotType: ShotTypeSchema,
  durationSec: z.number().min(1),
  characters: z.array(SlugSchema).describe("Postavy v záběru"),
  action: z.string().describe("Co se v záběru děje (akce, pohyb)"),
  emotions: z.array(CharacterEmotionSchema),
  dialogue: z.array(DialogueLineSchema),
  soundNotes: z.string().describe("Hudba, ruchy, atmosféra"),
  visualNotes: z.string().describe("Kompozice, pohyb kamery, klíčové pózy – podklad pro image prompt"),
});

export const SceneSchema = z.object({
  sceneNumber: z.number().int().min(1),
  locationId: SlugSchema,
  timeOfDay: TimeOfDaySchema,
  summary: z.string(),
  shots: z.array(ShotSchema).min(1),
});

export const GeneratedBySchema = z.object({
  mode: z.enum(["claude", "template"]),
  model: z.string().nullable(),
  generatedAt: IsoDateSchema,
  note: z.string().nullable(),
  usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() }).nullable(),
});

export const ProductionStepSchema = z.object({
  stage: z.enum(["audio", "visual", "render", "publish"]),
  provider: z.string(),
  status: z.enum(["done", "skipped", "failed"]),
  outputRef: z.string().nullable().describe("Cesta/URL výstupu"),
  note: z.string(),
  at: IsoDateSchema,
});

export const ProductionStateSchema = z.object({
  status: z
    .enum(["script_only", "prepared", "produced", "published", "failed"])
    .describe("prepared = podklady připraveny (stuby), produced = video hotové, published = zveřejněno"),
  steps: z.array(ProductionStepSchema),
});

export const EpisodeScriptSchema = z.object({
  id: z.string(),
  episodeNumber: z.number().int().min(1),
  title: z.string(),
  logline: z.string(),
  synopsis: z.string(),
  basedOn: z.object({
    roundId: z.string(),
    question: z.string(),
    winningOptionId: OptionIdSchema,
    winningLabel: z.string(),
    resolutionMethod: ResolutionMethodSchema,
    outcome: RoundOutcomeSchema.describe("funded = volba splněna, fallback = nouzové řešení"),
    appliedLabel: z.string(),
    appliedDescription: z.string(),
  }),
  generatedBy: GeneratedBySchema,
  cast: z.array(SlugSchema),
  estimatedDurationSec: z.number(),
  scenes: z.array(SceneSchema).min(1),
  continuityNotes: z.array(z.string()),
  worldFlags: z.record(z.string(), FlagValueSchema).describe("Trvalé změny světa vyplývající z dílu"),
  nextVote: z.object({
    question: z.string(),
    context: z.string(),
    options: z.array(VoteOptionSchema).min(2).max(4),
  }),
  nextRoundId: z.string().nullable(),
  qa: z.object({ warnings: z.array(z.string()) }),
  production: ProductionStateSchema,
});

export type ShotType = z.infer<typeof ShotTypeSchema>;
export type DialogueLine = z.infer<typeof DialogueLineSchema>;
export type Shot = z.infer<typeof ShotSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type GeneratedBy = z.infer<typeof GeneratedBySchema>;
export type ProductionStep = z.infer<typeof ProductionStepSchema>;
export type EpisodeScript = z.infer<typeof EpisodeScriptSchema>;
