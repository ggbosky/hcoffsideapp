import { readFileSync } from "node:fs";
import { z } from "zod";
import { AspectRatioSchema, type EpisodeFormat } from "./domain/format";
import type { WorldState } from "./domain";
import { IngestionConfigSchema } from "./ingestion/config";
import { PacingConfigSchema, type PacingConfig } from "./pacing/config";
import { CostsConfigSchema } from "./reporting/config";

/**
 * Ladění produkce (krok 6) – config/production.json (jiná cesta: PRODUCTION_CONFIG):
 *  - pacing    kontrola tempa a délky + automatické dělení replik/záběrů,
 *  - ingestion zdroje hlasů a interakcí z reálného světa a jejich váhy,
 *  - costs     ceník pro přehled nákladů dílu,
 *  - formats   režimy dílů (krok 9): hlavní ~8min díl vs. krátký denní díl 45–75 s.
 */
const FormatSettingsSchema = z.object({
  label: z.string(),
  aspect: AspectRatioSchema.describe("Hlavní poměr stran (render episode.mp4)"),
  targetSec: z.number().positive().nullable().describe("Cílová délka; null = pacing.targetSec / world.series.targetEpisodeLengthSec"),
  minSec: z.number().positive().nullable().describe("Spodní hranice délky (jinak cíl × (1 − tolerance))"),
  maxSec: z.number().positive().nullable().describe("Horní hranice délky (jinak cíl × (1 + tolerance))"),
  roundHours: z.number().positive().nullable().describe("Jak dlouho se hlasuje o pokračování; null = economy.round.durationHours"),
  maxCommunityEvents: z.number().int().min(0).nullable().describe("Kolik komunitních událostí se vejde do dílu; null = community.events.maxPerEpisode"),
  maxScenes: z.number().int().min(1).nullable().describe("Nejvíc scén (krátký díl = rychlý spád)"),
  recap: z.object({
    enabled: z.boolean().describe("Připomenout krátké díly od posledního hlavního dílu"),
    maxItems: z.number().int().min(0).max(20),
  }),
  pacing: PacingConfigSchema.omit({ autoSplit: true, enforce: true }).partial().describe("Úpravy kontroly tempa pro tento formát"),
});

const DEFAULT_FORMATS = {
  default: "full_episode" as const,
  fullEvery: 4,
  full_episode: {
    label: "Hlavní díl",
    aspect: "16:9" as const,
    targetSec: null,
    minSec: null,
    maxSec: null,
    roundHours: null,
    maxCommunityEvents: null,
    maxScenes: null,
    recap: { enabled: true, maxItems: 6 },
    pacing: {},
  },
  daily_short: {
    label: "Krátký denní díl",
    aspect: "9:16" as const,
    targetSec: 60,
    minSec: 45,
    maxSec: 75,
    roundHours: 24,
    maxCommunityEvents: 1,
    maxScenes: 3,
    recap: { enabled: false, maxItems: 0 },
    pacing: { minScenes: 2, maxLineSec: 6, maxShotSec: 10, maxStaticSec: 6, maxSceneSec: 40, maxMonologueLines: 2 },
  },
};

export const FormatsConfigSchema = z.object({
  default: z.enum(["full_episode", "daily_short", "auto"]).describe("Formát pro automatické uzavření kola (tick, plánovač); auto = podle fullEvery"),
  fullEvery: z.number().int().min(2).max(30).describe("auto: každý N-tý díl je hlavní, mezi nimi krátké denní díly"),
  full_episode: FormatSettingsSchema,
  daily_short: FormatSettingsSchema,
});
export type FormatsConfig = z.infer<typeof FormatsConfigSchema>;
export type FormatSettings = z.infer<typeof FormatSettingsSchema>;

export const ProductionConfigSchema = z.object({
  $schema: z.string().optional(),
  pacing: PacingConfigSchema,
  ingestion: IngestionConfigSchema,
  costs: CostsConfigSchema,
  formats: FormatsConfigSchema.default(DEFAULT_FORMATS).describe("Režimy dílů: full_episode (16:9, ~8 min) a daily_short (9:16, 45–75 s)"),
});

export type ProductionConfig = z.infer<typeof ProductionConfigSchema>;

export function parseProductionConfig(raw: unknown, source = "config/production.json"): ProductionConfig {
  const parsed = ProductionConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace produkce ${source}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadProductionConfig(file: string): ProductionConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci produkce ${file}: ${(err as Error).message}`);
  }
  return parseProductionConfig(raw, file);
}

// ── formáty dílů (krok 9) ────────────────────────────────────────────────────

/** Kontrola tempa pro formát: základ `pacing` + úpravy formátu; cíl a tolerance z min/max délky. */
export function pacingFor(production: Pick<ProductionConfig, "pacing" | "formats">, format: EpisodeFormat): PacingConfig {
  const f = production.formats[format];
  const base: PacingConfig = { ...production.pacing, ...f.pacing, autoSplit: production.pacing.autoSplit, enforce: production.pacing.enforce };
  const targetSec = f.targetSec ?? base.targetSec;
  if (targetSec && f.minSec && f.maxSec) {
    // 45–75 s kolem 60 s → tolerance ±25 %
    const tolerance = Math.max((targetSec - f.minSec) / targetSec, (f.maxSec - targetSec) / targetSec);
    return { ...base, targetSec, tolerance: Math.round(tolerance * 1000) / 1000 };
  }
  return { ...base, targetSec };
}

/** Cílová délka dílu daného formátu v sekundách. */
export function targetSecForFormat(production: Pick<ProductionConfig, "pacing" | "formats">, world: Pick<WorldState, "series">, format: EpisodeFormat): number {
  return pacingFor(production, format).targetSec ?? world.series.targetEpisodeLengthSec;
}

/** Rozmezí délky dílu (pro generátor a kontrolu kvality). */
export function lengthRangeFor(production: Pick<ProductionConfig, "pacing" | "formats">, world: Pick<WorldState, "series">, format: EpisodeFormat) {
  const f = production.formats[format];
  const p = pacingFor(production, format);
  const target = p.targetSec ?? world.series.targetEpisodeLengthSec;
  return { targetSec: target, minSec: f.minSec ?? Math.round(target * (1 - p.tolerance)), maxSec: f.maxSec ?? Math.round(target * (1 + p.tolerance)) };
}

/**
 * Formát dalšího dílu, když ho nikdo nezvolil (automatické uzavření kola):
 * pevný `default`, nebo `auto` = každý `fullEvery`-tý díl hlavní (např. 4 → 3 krátké + hlavní).
 */
export function defaultFormatFor(production: Pick<ProductionConfig, "formats">, episodeNumber: number): EpisodeFormat {
  const f = production.formats;
  if (f.default !== "auto") return f.default;
  return episodeNumber % f.fullEvery === 0 ? "full_episode" : "daily_short";
}
