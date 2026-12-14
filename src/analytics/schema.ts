import { z } from "zod";

/*
 * Analytika epizod a hlasovacích kol (krok 8) – DATA_DIR/analytics.json.
 * Metriky se počítají z dat (kola, díly, běhy pipeline, účetní kniha rozpočtu) a ukládají se jako
 * historie: záznam dílu, který zmizel návratem na zálohu nebo resetem, zůstane s `removedAt`.
 * Ruční zásahy, které jinde zapsané nejsou (úprava tempa, návrat, ruční import, vynucený přepočet…),
 * se zapisují sem do `interventions`; opakování po chybě a zamítnutí balíčku se čtou z historie běhů.
 */

export const OptionShareSchema = z.object({
  optionId: z.string(),
  label: z.string(),
  cost: z.number(),
  votes: z.number().int().describe("Hlasy z aplikace + ze sítí"),
  weight: z.number().describe("Váha hlasů (1 + posílení, externí hlasy × váha zdroje)"),
  share: z.number().min(0).max(1).describe("Podíl na váze hlasů v kole"),
  won: z.boolean(),
});

export const RoundMetricsSchema = z.object({
  roundId: z.string(),
  forEpisode: z.number().int(),
  question: z.string(),
  status: z.enum(["open", "closed"]),
  openedAt: z.string(),
  closedAt: z.string().nullable(),
  durationHours: z.number().nullable(),
  /** Díl, jehož cliffhanger kolo otevřel (odezva na díl). */
  sourceEpisodeId: z.string().nullable(),
  votes: z.object({ app: z.number().int(), external: z.number().int(), total: z.number().int() }),
  voters: z.number().int().describe("Různí hlasující v aplikaci"),
  totalWeight: z.number(),
  boostPoints: z.number(),
  points: z.object({ total: z.number(), byType: z.record(z.string(), z.number()), bySource: z.record(z.string(), z.number()) }),
  interactions: z.record(z.string(), z.number()).describe("Počty interakcí podle typu (aplikace + sítě)"),
  actions: z.number().describe("Zapojení = hlasy + interakce (aplikace i sítě)"),
  options: z.array(OptionShareSchema),
  winner: z.object({ optionId: z.string(), label: z.string(), share: z.number() }).nullable(),
  margin: z.number().nullable().describe("Náskok vítěze před druhou možností (podíl 0–1)"),
  outcome: z.enum(["funded", "fallback"]).nullable(),
  shortfall: z.number().nullable(),
  costCoverage: z.number().nullable().describe("Kasa před rozhodnutím / cena vítězné volby (1 = přesně stačila)"),
  recordedAt: z.string(),
  removedAt: z.string().nullable(),
});

export const INTERVENTION_KINDS = [
  "retry",
  "rejection",
  "pacing_fix",
  "rollback",
  "manual_ingest",
  "reset",
  "force_rerun",
  "gate_recheck",
  "community_moderation",
] as const;
export const InterventionKindSchema = z.enum(INTERVENTION_KINDS);

export const INTERVENTION_AREAS = ["close_voting", "script", "audio", "video", "package", "approval", "publish", "voting", "world", "community"] as const;
export const InterventionAreaSchema = z.enum(INTERVENTION_AREAS);

export const InterventionSchema = z.object({
  id: z.string(),
  at: z.string(),
  kind: InterventionKindSchema,
  area: InterventionAreaSchema,
  episodeId: z.string().nullable(),
  roundId: z.string().nullable(),
  by: z.string().nullable().describe("Kdo zásah udělal / odkud (cli, ui, editor…)"),
  note: z.string(),
  /** Odvozeno z historie běhů (opakování, zamítnutí) – neukládá se, počítá se vždy znovu. */
  derived: z.boolean(),
});

export const EpisodeMetricsSchema = z.object({
  episodeId: z.string(),
  episodeNumber: z.number().int(),
  title: z.string(),
  generator: z.object({ mode: z.string(), model: z.string().nullable(), note: z.string().nullable() }),
  fromRoundId: z.string(),
  winnerLabel: z.string(),
  winnerShare: z.number().nullable(),
  outcome: z.enum(["funded", "fallback"]),
  shortfall: z.number(),
  community: z.object({ events: z.number().int(), incorporated: z.number().int(), libraryItems: z.number().int() }),
  qaWarnings: z.number().int(),
  durationSec: z.number().nullable().describe("Délka videa (nebo audia, dokud video není)"),
  durationSource: z.enum(["video", "audio", "estimate"]),
  targetSec: z.number(),
  lengthDeviationPct: z.number().nullable(),
  pacingScore: z.number().nullable(),
  pipeline: z.object({
    stage: z.string(),
    workSec: z.number().describe("Čistý čas práce kroků (součet pokusů)"),
    wallSec: z.number().nullable().describe("Od prvního kroku po poslední"),
    failures: z.number().int(),
    steps: z.array(z.object({ step: z.string(), status: z.string(), attempts: z.number().int(), totalSec: z.number() })),
    published: z.boolean(),
    live: z.boolean(),
  }),
  gate: z.object({ video: z.string().nullable(), package: z.string().nullable() }),
  cost: z.object({ total: z.number(), llm: z.number(), tts: z.number(), images: z.number() }),
  budgetFallbacks: z.number().int(),
  /** Odezva na díl: zapojení v kole, které díl otevřel svým cliffhangerem. */
  response: z.object({ roundId: z.string().nullable(), actions: z.number().nullable(), votes: z.number().nullable(), closed: z.boolean() }),
  interventions: z.object({ total: z.number().int(), byKind: z.record(z.string(), z.number()) }),
  recordedAt: z.string(),
  removedAt: z.string().nullable(),
});

export const AnalyticsStoreSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string().nullable(),
  rounds: z.array(RoundMetricsSchema),
  episodes: z.array(EpisodeMetricsSchema),
  interventions: z.array(InterventionSchema),
});

export type OptionShare = z.infer<typeof OptionShareSchema>;
export type RoundMetrics = z.infer<typeof RoundMetricsSchema>;
export type InterventionKind = z.infer<typeof InterventionKindSchema>;
export type InterventionArea = z.infer<typeof InterventionAreaSchema>;
export type Intervention = z.infer<typeof InterventionSchema>;
export type EpisodeMetrics = z.infer<typeof EpisodeMetricsSchema>;
export type AnalyticsStoreData = z.infer<typeof AnalyticsStoreSchema>;

export const ANALYTICS_FILE = "analytics.json";

export const KIND_LABELS: Record<InterventionKind, string> = {
  retry: "opakování po chybě",
  rejection: "zamítnutí balíčku",
  pacing_fix: "úprava tempa",
  rollback: "návrat na zálohu",
  manual_ingest: "ruční zadání hlasů",
  reset: "reset dat",
  force_rerun: "vynucený přepočet kroku",
  gate_recheck: "ruční kontrola kvality",
  community_moderation: "moderace komunity",
};

export const AREA_LABELS: Record<InterventionArea, string> = {
  close_voting: "Uzavření kola",
  script: "Scénář",
  audio: "Audio",
  video: "Video",
  package: "Balíček",
  approval: "Schválení",
  publish: "Publikace",
  voting: "Hlasování",
  world: "Stav světa",
  community: "Komunita",
};
