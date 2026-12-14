import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AppError } from "./shared/errors";

/*
 * Prostředí běhu (krok 7): dev / test / staging / prod.
 *
 * Každé prostředí má vlastní datovou složku (stav světa, díly, běhy, zálohy, rozpočet) a výstupy,
 * takže testovací běh nikdy nepřepíše ostrý svět ani ostrá videa. Datová složka se při prvním
 * startu „označí“ souborem .environment.json – aplikace pak odmítne nad ní běžet v jiném prostředí
 * (např. omylem spuštěný staging s DATA_DIR ostrých dat).
 */

export const ENV_NAMES = ["dev", "test", "staging", "prod"] as const;
export const EnvNameSchema = z.enum(ENV_NAMES);
export type EnvName = z.infer<typeof EnvNameSchema>;

export const EnvironmentProfileSchema = z.object({
  label: z.string().min(1),
  dataDir: z.string().min(1).describe("Výchozí DATA_DIR prostředí (proměnná DATA_DIR má přednost)"),
  allowLivePublish: z.boolean().describe("Smí se publikovat naostro (DRY_RUN=false)? Doporučeno jen prod."),
  paidApis: z.boolean().describe("false = vždy šablona, mock hlasy a lokální obrázky (žádné placené API)"),
  budgetScale: z.number().min(0).describe("Násobek rozpočtových stropů (např. 0.25 pro vývoj)"),
});

export const EnvironmentsConfigSchema = z.object({
  dev: EnvironmentProfileSchema,
  test: EnvironmentProfileSchema,
  staging: EnvironmentProfileSchema,
  prod: EnvironmentProfileSchema,
});

export type EnvironmentProfile = z.infer<typeof EnvironmentProfileSchema>;
export type EnvironmentsConfig = z.infer<typeof EnvironmentsConfigSchema>;

export interface ResolvedEnvironment extends EnvironmentProfile {
  name: EnvName;
  /** Proč aplikace přepnula na offline režim (paidApis=false) – pro hlášky. */
  notes: string[];
}

const ALIASES: Record<string, EnvName> = {
  dev: "dev",
  development: "dev",
  local: "dev",
  test: "test",
  testing: "test",
  ci: "test",
  staging: "staging",
  stage: "staging",
  prod: "prod",
  production: "prod",
};

/** Název prostředí z APP_ENV (aliasy: development, production, ci…); výchozí dev. */
export function envNameFrom(raw: string | undefined): EnvName {
  const key = raw?.trim().toLowerCase();
  if (!key) return "dev";
  const name = ALIASES[key];
  if (!name) throw new Error(`Proměnná APP_ENV musí být jedna z: ${ENV_NAMES.join(", ")} (je "${raw}")`);
  return name;
}

export function resolveEnvironment(raw: string | undefined, cfg: EnvironmentsConfig): ResolvedEnvironment {
  const name = envNameFrom(raw);
  return { name, ...cfg[name], notes: [] };
}

/** Obsah značky .environment.json v datové/výstupní složce. */
export interface EnvironmentMarker {
  environment: EnvName;
  createdAt: string;
}

export const MARKER_FILE = ".environment.json";

/**
 * Ověří, že složka patří tomuto prostředí (a novou označí). Chrání ostrá data:
 * `APP_ENV=dev` nad složkou označenou `prod` skončí srozumitelnou chybou dřív, než se cokoli zapíše.
 */
export async function claimDirectory(dir: string, env: EnvName, now: string): Promise<{ created: boolean }> {
  const file = path.join(dir, MARKER_FILE);
  if (existsSync(file)) {
    let marker: Partial<EnvironmentMarker> = {};
    try {
      marker = JSON.parse(await readFile(file, "utf8")) as Partial<EnvironmentMarker>;
    } catch {
      // poškozená značka → přepíše se níže
    }
    if (marker.environment && marker.environment !== env) {
      throw new AppError(
        `Složka ${dir} patří prostředí „${marker.environment}“, ale aplikace běží jako „${env}“. ` +
          `Nastav APP_ENV=${marker.environment}, nebo pro ${env} použij jinou složku (DATA_DIR / OUTPUT_DIR).`,
        409,
        "environment_mismatch",
      );
    }
    if (marker.environment === env) return { created: false };
  }
  await mkdir(dir, { recursive: true });
  const marker: EnvironmentMarker = { environment: env, createdAt: now };
  await writeFile(file, `${JSON.stringify(marker, null, 2)}\n`, "utf8");
  return { created: true };
}
