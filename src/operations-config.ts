import { readFileSync } from "node:fs";
import { z } from "zod";
import { BudgetConfigSchema } from "./budget/config";
import { EnvironmentsConfigSchema } from "./environment";
import { QualityGateConfigSchema } from "./quality-gate/config";
import { SnapshotsConfigSchema } from "./snapshots/config";

/**
 * Provoz a odolnost (krok 7) – config/operations.json (jiná cesta: OPERATIONS_CONFIG):
 *  - budget        rozpočtové stropy pro placené kroky (LLM, TTS, obrázky) a limity rozsahu dílu,
 *  - snapshots     zálohy stavu světa před uzavřením kola / zápisem dílu a návrat zpět (rollback),
 *  - qualityGate   automatická kontrola výstupů před „video hotové“ a „čeká na schválení“,
 *  - environments  profily dev / test / staging / prod (oddělená data, výstupy a pravidla).
 */
export const OperationsConfigSchema = z.object({
  $schema: z.string().optional(),
  budget: BudgetConfigSchema,
  snapshots: SnapshotsConfigSchema,
  qualityGate: QualityGateConfigSchema,
  environments: EnvironmentsConfigSchema,
});

export type OperationsConfig = z.infer<typeof OperationsConfigSchema>;

export function parseOperationsConfig(raw: unknown, source = "config/operations.json"): OperationsConfig {
  const parsed = OperationsConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná provozní konfigurace ${source}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadOperationsConfig(file: string): OperationsConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst provozní konfiguraci ${file}: ${(err as Error).message}`);
  }
  return parseOperationsConfig(raw, file);
}
