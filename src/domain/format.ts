import { z } from "zod";

/*
 * Formáty dílů a poměry stran (krok 9).
 *
 *   full_episode – souhrnný hlavní díl (~8 min, 16:9): rekapitulace krátkých dílů, víc lokací a dialogů
 *   daily_short  – krátký denní díl (45–75 s, 9:16): rychlý spád, jedna jasná volba na konci
 *
 * Oba formáty sdílejí stejný stav světa (world-state) a stejnou řadu čísel dílů – krátký díl je
 * plnohodnotný díl příběhu, jen kratší; hlavní díl ho v rekapitulaci připomene.
 */

export const EPISODE_FORMATS = ["full_episode", "daily_short"] as const;
export const EpisodeFormatSchema = z.enum(EPISODE_FORMATS);
export type EpisodeFormat = z.infer<typeof EpisodeFormatSchema>;

export const ASPECT_RATIOS = ["16:9", "9:16"] as const;
export const AspectRatioSchema = z.enum(ASPECT_RATIOS);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const FORMAT_LABEL: Record<EpisodeFormat, string> = { full_episode: "hlavní díl", daily_short: "krátký denní díl" };

/** Formát dílu (starší díly bez pole = hlavní díl). */
export const episodeFormat = (ep: { format?: EpisodeFormat | null }): EpisodeFormat => ep.format ?? "full_episode";

/** Hlavní poměr stran formátu: hlavní díl na šířku, krátký díl na výšku. */
export const primaryAspect = (format: EpisodeFormat): AspectRatio => (format === "daily_short" ? "9:16" : "16:9");

/** Připomenutí předchozího dílu v rekapitulaci. */
export const RecapItemSchema = z.object({
  episode: z.number().int(),
  title: z.string(),
  summary: z.string(),
  format: EpisodeFormatSchema,
});
export type RecapItem = z.infer<typeof RecapItemSchema>;
