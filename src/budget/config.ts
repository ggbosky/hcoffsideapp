import { z } from "zod";

const Usd = z.number().min(0).nullable();

/** Strop v měně ceníku (null = bez stropu). */
const ServiceLimitsSchema = z.object({
  totalUsd: Usd.describe("Všechny placené služby dohromady"),
  llmUsd: Usd.describe("Scénář (Claude)"),
  ttsUsd: Usd.describe("Hlasy (ElevenLabs)"),
  imagesUsd: Usd.describe("Generované obrázky"),
});

/**
 * Rozpočtové stropy (config/operations.json › budget). Částky jsou v měně ceníku
 * config/production.json › costs (výchozí USD) a počítají se z jeho cen.
 */
export const BudgetConfigSchema = z.object({
  mode: z
    .enum(["off", "fallback", "block"])
    .describe("Co udělat při překročení: fallback = levnější režim (šablona, mock hlasy, knihovna obrázků), block = zastavit krok, off = jen evidovat"),
  timezone: z.string().min(1).describe("Časové pásmo pro denní limit (IANA, např. Europe/Prague)"),
  perEpisode: ServiceLimitsSchema.describe("Strop na jeden díl"),
  daily: ServiceLimitsSchema.describe("Strop na kalendářní den (napříč díly)"),
  limits: z
    .object({
      maxScenes: z.number().int().min(1).nullable(),
      maxLines: z.number().int().min(1).nullable(),
      maxChars: z.number().int().min(1).nullable().describe("Znaky k namluvení (repliky + vypravěč)"),
      maxImages: z.number().int().min(0).nullable().describe("Max. nově generovaných obrázků na jeden render"),
    })
    .describe("Limity rozsahu dílu před placeným krokem (TTS, obrázky)"),
  ttsCacheAware: z.boolean().describe("Odhad TTS odečte repliky, které už jsou v cache (namluvené dřív)"),
});

export type BudgetConfig = z.infer<typeof BudgetConfigSchema>;
export type BudgetMode = BudgetConfig["mode"];
export type ServiceLimits = z.infer<typeof ServiceLimitsSchema>;
