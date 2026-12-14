import { z } from "zod";

/** Externí zdroj hlasů a interakcí (config/production.json › ingestion.sources). */
export const IngestionSourceSchema = z.object({
  label: z.string(),
  kind: z.enum(["web", "social", "manual"]).describe("web = vlastní web/API, social = síť (souhrnná čísla), manual = ruční zadání"),
  multiplier: z.number().min(0).max(10).describe("Násobek bodů z economy.json (0,5 = like ze sítě má poloviční váhu)"),
  voteWeight: z.number().min(0).max(10).describe("Váha jednoho externího hlasu v hlasování (vnitřní hlas má váhu 1 + posílení)"),
  maxPointsPerRound: z.number().min(0).nullable().describe("Strop bodů do kasy z tohoto zdroje za kolo; null = bez stropu"),
});

export const IngestionConfigSchema = z.object({
  allowUnknownSources: z.boolean().describe("Přijmout i zdroj, který není v seznamu (s výchozími vahami)"),
  defaultSource: z.string().describe("Zdroj, když ho dávka neuvádí"),
  sources: z.record(z.string().regex(/^[a-z0-9_-]+$/), IngestionSourceSchema),
  http: z.object({ timeoutSec: z.number().positive().max(120) }),
});

export type IngestionSource = z.infer<typeof IngestionSourceSchema>;
export type IngestionConfig = z.infer<typeof IngestionConfigSchema>;
