import { readFileSync } from "node:fs";
import { z } from "zod";
import { IngestionConfigSchema } from "./ingestion/config";
import { PacingConfigSchema } from "./pacing/config";
import { CostsConfigSchema } from "./reporting/config";

/**
 * Ladění produkce (krok 6) – config/production.json (jiná cesta: PRODUCTION_CONFIG):
 *  - pacing    kontrola tempa a délky + automatické dělení replik/záběrů,
 *  - ingestion zdroje hlasů a interakcí z reálného světa a jejich váhy,
 *  - costs     ceník pro přehled nákladů dílu.
 */
export const ProductionConfigSchema = z.object({
  $schema: z.string().optional(),
  pacing: PacingConfigSchema,
  ingestion: IngestionConfigSchema,
  costs: CostsConfigSchema,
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
