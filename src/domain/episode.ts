import { z } from "zod";
import { FlagValueSchema, IsoDateSchema, SlugSchema } from "./common";
import { EpisodeCommunitySchema } from "./community";
import { AspectRatioSchema, EpisodeFormatSchema, RecapItemSchema } from "./format";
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

/** Sekundy na ose dílu (zaokrouhleno na ms). */
const Seconds = z.number().min(0);

export const DialogueLineSchema = z.object({
  characterId: SlugSchema,
  text: z.string(),
  emotion: z.string(),
  delivery: z.string().describe("Pokyn pro hlas/TTS: tempo, hlasitost, intonace"),
  // ↓ doplní zvukové studio (modul audio)
  audioFilePath: z.string().optional().describe("Klip repliky, relativně k OUTPUT_DIR"),
  startTimeSeconds: Seconds.optional().describe("Začátek repliky na ose dílu"),
  durationSeconds: Seconds.optional().describe("Změřená délka klipu"),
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
  // ↓ doplní zvukové studio
  startTimeSeconds: Seconds.optional(),
  endTimeSeconds: Seconds.optional(),
});

export const SceneSchema = z.object({
  sceneNumber: z.number().int().min(1),
  locationId: SlugSchema,
  timeOfDay: TimeOfDaySchema,
  summary: z.string(),
  shots: z.array(ShotSchema).min(1),
  // ↓ doplní zvukové studio
  startTimeSeconds: Seconds.optional().describe("Začátek scény na ose dílu"),
  durationSeconds: Seconds.optional().describe("Přesná délka scény podle namluvených replik"),
  audioFilePath: z.string().optional().describe("Dialogová stopa scény (WAV), relativně k OUTPUT_DIR"),
});

export const GeneratedBySchema = z.object({
  mode: z.enum(["claude", "template"]),
  model: z.string().nullable(),
  generatedAt: IsoDateSchema,
  note: z.string().nullable(),
  usage: z.object({ inputTokens: z.number().int(), outputTokens: z.number().int() }).nullable(),
});

export const ProductionStepSchema = z.object({
  stage: z.enum(["audio", "visual", "render", "qa_video", "package", "qa_package", "publish"]),
  provider: z.string(),
  status: z.enum(["done", "skipped", "failed"]),
  outputRef: z.string().nullable().describe("Cesta/URL výstupu"),
  note: z.string(),
  at: IsoDateSchema,
});

export const ProductionStateSchema = z.object({
  status: z
    .enum(["script_only", "prepared", "produced", "published", "failed"])
    .describe("prepared = audio hotové, produced = video hotové, published = zveřejněno (ne dry-run); podrobný stav běhu je v PipelineRun"),
  steps: z.array(ProductionStepSchema),
});

export const NarrationSegmentSchema = z.object({
  kind: z.enum(["intro", "outro"]),
  text: z.string(),
  audioFilePath: z.string(),
  startTimeSeconds: Seconds,
  durationSeconds: Seconds,
});

/** Výsledek zvukového studia – souhrn pro přehled dílu a pro render. */
export const EpisodeAudioSchema = z.object({
  provider: z.string().describe("elevenlabs | mock"),
  silent: z.boolean().describe("true = tiché zástupné klipy (mock), ne skutečný hlas"),
  generatedAt: IsoDateSchema,
  sampleRate: z.number().int(),
  pauseBetweenLinesSec: Seconds,
  totalDurationSeconds: Seconds,
  targetDurationSeconds: Seconds,
  lines: z.number().int().describe("Počet namluvených replik"),
  cachedLines: z.number().int().describe("Kolik replik se vzalo z cache (bez nového volání TTS)"),
  narration: z.array(NarrationSegmentSchema),
  fullMixPath: z.string().nullable().describe("Celá dialogová stopa dílu (WAV)"),
  mixPath: z.string().nullable().optional().describe("Finální mix dílu: hlasy + hudba + efekty (WAV) – z něj se renderuje video"),
  manifestPath: z.string().describe("audio-manifest.json, relativně k OUTPUT_DIR"),
  warnings: z.array(z.string()),
});

/** Jeden výstup renderu (celé video nebo rychlý náhled). */
export const VideoRenderSchema = z.object({
  path: z.string().describe("MP4 relativně k OUTPUT_DIR"),
  renderer: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  fromSeconds: Seconds.describe("Začátek vyrenderovaného úseku na ose dílu"),
  durationSeconds: Seconds.describe("Délka videa změřená z MP4"),
  sizeBytes: z.number().int(),
  renderedAt: IsoDateSchema,
  elapsedSeconds: Seconds,
});

/** Varianta videa v jiném poměru stran (stejný díl, jiné rozložení obrazu). */
export const VideoVariantSchema = z.object({
  aspect: AspectRatioSchema,
  planPath: z.string().describe("visual-plan-<poměr>.json relativně k OUTPUT_DIR"),
  plannedAt: IsoDateSchema,
  full: VideoRenderSchema.nullable(),
  preview: VideoRenderSchema.nullable(),
  warnings: z.array(z.string()),
});

/** Výsledek vizuální vrstvy a střižny – souhrn pro přehled dílu. */
export const EpisodeVideoSchema = z.object({
  planPath: z.string().describe("visual-plan.json relativně k OUTPUT_DIR"),
  plannedAt: IsoDateSchema,
  segments: z.number().int().describe("Úvod + scény + výzva k hlasování"),
  states: z.number().int().describe("Počet vizuálních stavů (kdo je na scéně, kdo mluví)"),
  subtitles: z.number().int(),
  boards: z.number().int().describe("Informační tabule (kasa, rozhodnutí, milník, hlasování)"),
  assets: z.object({
    library: z.number().int().describe("Obrázky z knihovny"),
    generated: z.number().int().describe("Nově vygenerované externí službou"),
    builtin: z.number().int().default(0).describe("Vestavěná kresba (postavy a lokace bez souboru v knihovně)"),
    placeholder: z.number().int().default(0).describe("Nouzové zástupné obrázky (dnes se nepoužívají)"),
  }),
  subtitlesPath: z.string().nullable().describe("Titulky SRT"),
  subtitlesVttPath: z.string().nullable().describe("Titulky WebVTT (přehrávač v prohlížeči)"),
  storyboard: z.array(
    z.object({ sceneNumber: z.number().int().nullable(), shotNumber: z.number().int().nullable(), label: z.string(), startTimeSeconds: Seconds, path: z.string() }),
  ),
  full: VideoRenderSchema.nullable(),
  preview: VideoRenderSchema.nullable(),
  warnings: z.array(z.string()),
  aspect: AspectRatioSchema.optional().describe("Poměr stran hlavního renderu (chybí = 16:9)"),
  variants: z
    .array(VideoVariantSchema)
    .optional()
    .describe("Další poměry stran ze stejného plánu (např. 9:16 upoutávka k hlavnímu dílu) – neovlivňují stav dílu ani kontrolu kvality"),
});

/** Souhrn kontroly tempa a délky (krok 6) – plný report je v episodes/<id>/pacing-report.json. */
export const PacingSummarySchema = z.object({
  checkedAt: z.string(),
  status: z.enum(["pass", "warn", "fail"]),
  score: z.number().min(0).max(100),
  measured: z.boolean().describe("true = změřeno z audia, false = odhad z textu replik"),
  estimatedSec: z.number(),
  targetSec: z.number(),
  issues: z.object({ error: z.number().int(), warn: z.number().int(), info: z.number().int() }),
  autoSplit: z
    .object({ lines: z.number().int().describe("Kolik replik bylo rozděleno"), shots: z.number().int().describe("Kolik záběrů přibylo") })
    .nullable(),
});

/** Výsledek kontroly kvality (krok 7) – „video hotové“ a „čeká na schválení“ platí jen s neselhanou kontrolou. */
export const QualityGateCheckSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.enum(["pass", "warn", "fail"]),
  detail: z.string(),
});

export const QualityGateResultSchema = z.object({
  stage: z.enum(["video", "package"]),
  status: z.enum(["pass", "warn", "fail"]),
  checkedAt: z.string(),
  /** Co bylo zkontrolováno: renderedAt videa, nebo otisk balíčku – starší výsledek pro nový výstup neplatí. */
  subject: z.string(),
  enforce: z.enum(["off", "warn", "block"]),
  checks: z.array(QualityGateCheckSchema),
});

export const EpisodeQualityGateSchema = z.object({
  video: QualityGateResultSchema.nullable(),
  package: QualityGateResultSchema.nullable(),
});

export const EpisodeScriptSchema = z.object({
  id: z.string(),
  episodeNumber: z.number().int().min(1),
  format: EpisodeFormatSchema.optional().describe("full_episode = hlavní ~8min díl (16:9), daily_short = krátký denní díl 45–75 s (9:16); chybí = full_episode"),
  title: z.string(),
  logline: z.string(),
  hook: z.string().optional().describe("Háček – první věta vypravěče (teaser dílu); starší díly ho nemají"),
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
  audio: EpisodeAudioSchema.nullable().default(null).describe("Výsledek zvukového studia (null = audio zatím nevzniklo)"),
  video: EpisodeVideoSchema.nullable().default(null).describe("Vizuály a render videa (null = zatím nevzniklo)"),
  pacing: PacingSummarySchema.nullable().optional().describe("Kontrola tempa a délky (krok 6)"),
  qualityGate: EpisodeQualityGateSchema.nullable().optional().describe("Kontrola kvality výstupů před dalším krokem (krok 7)"),
  community: EpisodeCommunitySchema.nullable().optional().describe("Komunitní události a nápady z katalogu zapracované do dílu (krok 8)"),
  recap: z.array(RecapItemSchema).optional().describe("Hlavní díl: krátké díly od posledního hlavního dílu, které rekapituluje (krok 9)"),
});

export type ShotType = z.infer<typeof ShotTypeSchema>;
export type TimeOfDay = z.infer<typeof TimeOfDaySchema>;
export type DialogueLine = z.infer<typeof DialogueLineSchema>;
export type Shot = z.infer<typeof ShotSchema>;
export type Scene = z.infer<typeof SceneSchema>;
export type GeneratedBy = z.infer<typeof GeneratedBySchema>;
export type ProductionStep = z.infer<typeof ProductionStepSchema>;
export type PacingSummary = z.infer<typeof PacingSummarySchema>;
export type EpisodeScript = z.infer<typeof EpisodeScriptSchema>;
export type EpisodeAudio = z.infer<typeof EpisodeAudioSchema>;
export type NarrationSegment = z.infer<typeof NarrationSegmentSchema>;
export type EpisodeVideo = z.infer<typeof EpisodeVideoSchema>;
export type QualityGateCheck = z.infer<typeof QualityGateCheckSchema>;
export type QualityGateResult = z.infer<typeof QualityGateResultSchema>;
export type EpisodeQualityGate = z.infer<typeof EpisodeQualityGateSchema>;
export type VideoRender = z.infer<typeof VideoRenderSchema>;
export type VideoVariant = z.infer<typeof VideoVariantSchema>;
