import { readFileSync } from "node:fs";
import { z } from "zod";

/**
 * Konfigurace bodové ekonomiky – jeden soubor (config/economy.json), aby šly váhy
 * interakcí a pravidla kola ladit bez zásahu do kódu.
 */
export const InteractionRuleSchema = z.object({
  label: z.string(),
  points: z.number().min(0).describe("Kolik bodů interakce přinese do klubové kasy"),
  limit: z.object({
    scope: z.enum(["round", "lifetime"]).describe("round = limit v rámci kola, lifetime = za celou dobu"),
    max: z.number().int().min(1),
  }),
});

export const EconomyConfigSchema = z.object({
  $schema: z.string().optional(),
  interactions: z
    .record(z.string().regex(/^[a-z_]+$/, "Typ interakce: malá písmena a _"), InteractionRuleSchema)
    .refine((r) => "vote" in r, "interactions musí obsahovat typ 'vote'"),
  boost: z.object({
    maxPerVote: z.number().int().min(0).describe("Kolik bodů z konta smí fanoušek přidat k hlasu"),
    treasuryPointsPerBoost: z.number().min(0).describe("Kolik bodů přiteče do kasy za 1 bod posílení"),
  }),
  wallet: z.object({
    startingPoints: z.number().int().min(0),
    participationReward: z.number().int().min(0),
    winBonus: z.number().int().min(0),
  }),
  round: z.object({
    durationHours: z.number().positive().describe("Výchozí délka hlasovacího kola"),
    quorumWeight: z.number().int().min(0),
    tieBreak: z.enum(["default", "seeded-random"]),
  }),
});

export type EconomyConfig = z.infer<typeof EconomyConfigSchema>;
export type InteractionRule = z.infer<typeof InteractionRuleSchema>;

export function loadEconomyConfig(file: string): EconomyConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci ekonomiky ${file}: ${(err as Error).message}`);
  }
  const parsed = EconomyConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace ekonomiky ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
