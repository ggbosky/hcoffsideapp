import { readFileSync } from "node:fs";
import { z } from "zod";
import { AspectRatioSchema } from "../domain/format";

/*
 * Vícekanálová distribuce (krok 9) – config/distribution.json (jiná cesta: DISTRIBUTION_CONFIG).
 *
 * Výstupy (asset):
 *   full_episode – hlavní díl 16:9 (episode.mp4 dílu ve formátu full_episode)
 *   daily_short  – krátký denní díl 9:16 (episode.mp4 dílu ve formátu daily_short)
 *   teaser       – svislá upoutávka k hlavnímu dílu (episode-9x16.mp4, jinak svislý klip)
 */

export const DISTRIBUTION_ASSETS = ["full_episode", "daily_short", "teaser"] as const;
export const DistributionAssetSchema = z.enum(DISTRIBUTION_ASSETS);
export type DistributionAsset = z.infer<typeof DistributionAssetSchema>;

export const PLATFORM_IDS = ["youtube", "youtube_shorts", "tiktok", "instagram_reels", "facebook", "web"] as const;
export const PlatformIdSchema = z.enum(PLATFORM_IDS);
export type PlatformId = z.infer<typeof PlatformIdSchema>;

const Hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Čas ve tvaru HH:MM");

const CtaSchema = z.object({
  long: z.string().describe("Výzva u hlavního videa. Proměnné: {voteUrl} {question} {options} {series} {n}"),
  short: z.string().describe("Výzva u krátkého videa – hlasovací volba A/B"),
});

const PlatformSchema = z.object({
  label: z.string(),
  enabled: z.boolean(),
  accepts: z.array(DistributionAssetSchema).min(1).describe("Které výstupy se na platformu posílají"),
  aspect: AspectRatioSchema.nullable().describe("Vyžadovaný poměr stran (null = jakýkoli)"),
  maxDurationSec: z.number().positive().nullable().describe("Delší video platforma nepřijme"),
  titleMax: z.number().int().min(0).describe("0 = platforma nemá název (jen popisek)"),
  captionMax: z.number().int().min(50),
  maxHashtags: z.number().int().min(0),
  hashtags: z.array(z.string().regex(/^#\S+$/)),
  style: z.enum(["long", "short"]).describe("long = popis s kapitolami a odkazem, short = háček + volba A/B"),
  cta: CtaSchema.partial().optional().describe("Vlastní CTA platformy (jinak společné)"),
  slots: z.array(Hhmm).min(1).describe("Publikační sloty v místním čase (Europe/Prague)"),
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).describe("Dny publikace (0 = neděle)"),
  offsetMinutes: z.number().int().describe("Posun proti hlavnímu vydání (např. upoutávka −120 = 2 h před dílem)"),
  firstComment: z.boolean().describe("Připravit i připnutý komentář s hlasováním"),
});

export const DistributionConfigSchema = z.object({
  $schema: z.string().optional(),
  timezone: z.string().describe("Časové pásmo publikačních slotů"),
  leadMinutes: z.number().int().min(0).describe("Nejdřívější slot = teď + tolik minut"),
  horizonDays: z.number().int().min(1).max(60).describe("Jak daleko dopředu hledat volný slot"),
  autoPlan: z.boolean().describe("Po přípravě publikačního balíčku automaticky připravit výstupy pro platformy"),
  autoSchedule: z.boolean().describe("Připravené výstupy hned zařadit do nejbližších slotů"),
  cta: CtaSchema,
  platforms: z.record(PlatformIdSchema, PlatformSchema),
  promo: z
    .object({ long: z.array(z.string()), short: z.array(z.string()) })
    .default({ long: [], short: [] })
    .describe("Odkazy na obchod a sítě do popisků (doplní se z config/promo.json)"),
});

export type DistributionConfig = z.infer<typeof DistributionConfigSchema>;
export type PlatformConfig = z.infer<typeof PlatformSchema>;

export function parseDistributionConfig(raw: unknown, source = "config/distribution.json"): DistributionConfig {
  const parsed = DistributionConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace distribuce ${source}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadDistributionConfig(file: string): DistributionConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci distribuce ${file}: ${(err as Error).message}`);
  }
  return parseDistributionConfig(raw, file);
}
