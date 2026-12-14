import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Komunitní smyčka a katalog nápadů (krok 8) – config/community.json (jiná cesta: COMMUNITY_CONFIG).
 */
export const CommunityConfigSchema = z.object({
  $schema: z.string().optional(),
  events: z.object({
    maxPerEpisode: z.number().int().min(0).max(5).describe("Kolik schválených událostí nejvýš zapracovat do jednoho dílu"),
    maxOpen: z.number().int().min(1).describe("Strop otevřených/navržených událostí najednou (ochrana proti spamu)"),
  }),
  polls: z.object({
    durationHours: z.number().positive().describe("Výchozí délka hlasování o detailu"),
    minOptions: z.number().int().min(2),
    maxOptions: z.number().int().min(2).max(12),
    minVotes: z.number().int().min(0).describe("Výchozí minimum hlasů pro platný výsledek"),
    allowSuggestions: z.boolean().describe("Výchozí: smí diváci přidávat vlastní možnosti?"),
    maxLabelLength: z.number().int().min(10).max(120),
  }),
  ideas: z.object({
    requireApproval: z.boolean().describe("Nápad diváka musí schválit tým (moderace) – doporučeno"),
    maxLength: z.number().int().min(40).max(600),
    maxOpenPerUser: z.number().int().min(1),
  }),
  challenges: z.object({
    durationHours: z.number().positive().describe("Výchozí délka komunitní výzvy"),
  }),
  library: z.object({
    file: z.string().describe("Katalog nápadů (scény, zvraty, dilemata, nouzová řešení)"),
    cooldownEpisodes: z.number().int().min(0).describe("Položka katalogu se nezopakuje dřív než po N dílech"),
    tagCooldownEpisodes: z.number().int().min(0).describe("Motivy (tagy) z posledních N dílů mají nižší prioritu"),
    offer: z.object({
      scene: z.number().int().min(0).max(6),
      twist: z.number().int().min(0).max(6),
      dilemma: z.number().int().min(0).max(6),
      fallback: z.number().int().min(0).max(6),
    }).describe("Kolik položek každého druhu dostane generátor jako inspiraci"),
  }),
});

export type CommunityConfig = z.infer<typeof CommunityConfigSchema>;

export function parseCommunityConfig(raw: unknown, source = "config/community.json"): CommunityConfig {
  const parsed = CommunityConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace komunity ${source}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadCommunityConfig(file: string): CommunityConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci komunity ${file}: ${(err as Error).message}`);
  }
  return parseCommunityConfig(raw, file);
}
