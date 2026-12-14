import type { BudgetConfig, ServiceLimits } from "./config";
import { dayIn, SERVICE_LABELS, spentOnDay, spentOnEpisode, type BudgetLedger, type BudgetService, type SpendTotals } from "./ledger";

/*
 * Rozpočtová brána (Budget Guard) – čisté rozhodnutí PŘED placeným krokem:
 * odhad + dosavadní útrata vs. stropy na díl a na den + limity rozsahu dílu.
 */

export type BudgetAction = "proceed" | "fallback" | "block" | "warn";

export interface BudgetScope {
  scenes?: number;
  lines?: number;
  chars?: number;
  images?: number;
}

export interface BudgetCheckInput {
  config: BudgetConfig;
  ledger: BudgetLedger;
  service: BudgetService;
  episodeId: string | null;
  /** Odhad ceny kroku; null = cena není v ceníku (nelze hlídat, jen upozornit). */
  estimate: number | null;
  now: string;
  scope?: BudgetScope;
  /** Existuje levnější náhradní režim (šablona, mock hlasy, knihovna obrázků)? */
  hasFallback: boolean;
}

export interface BudgetDecision {
  service: BudgetService;
  episodeId: string | null;
  action: BudgetAction;
  estimate: number;
  currency: string;
  day: string;
  reasons: string[];
  notes: string[];
  message: string;
  spent: { day: SpendTotals; episode: SpendTotals | null };
}

export const FALLBACK_LABELS: Record<BudgetService, string> = {
  llm: "šablonový generátor (bez API)",
  tts: "mock hlasy (tiché klipy)",
  images: "lokální knihovna a zástupné obrázky",
};

const SERVICE_KEY: Record<BudgetService, keyof ServiceLimits> = { llm: "llmUsd", tts: "ttsUsd", images: "imagesUsd" };

const fmt = (n: number, currency: string) => `${(Math.round(n * 100) / 100).toFixed(2)} ${currency}`;

export function checkBudget(input: BudgetCheckInput): BudgetDecision {
  const { config, ledger, service, episodeId } = input;
  const currency = ledger.currency;
  const day = dayIn(input.now, config.timezone);
  const est = input.estimate ?? 0;
  const spentDay = spentOnDay(ledger, day);
  const spentEp = episodeId ? spentOnEpisode(ledger, episodeId) : null;
  const reasons: string[] = [];
  const notes: string[] = [];
  if (input.estimate === null) notes.push(`Cena kroku „${SERVICE_LABELS[service]}“ není v ceníku – strop nejde ohlídat (config/production.json › costs).`);

  const over = (limit: number | null, spent: number, what: string) => {
    if (limit === null || est <= 0) return;
    if (spent + est > limit + 1e-9) reasons.push(`${what}: odhad ${fmt(est, currency)} + utraceno ${fmt(spent, currency)} > strop ${fmt(limit, currency)}`);
  };
  const key = SERVICE_KEY[service];
  over(config.daily.totalUsd, spentDay.total, "Denní strop celkem");
  over(config.daily[key], spentDay.byService[service], `Denní strop – ${SERVICE_LABELS[service]}`);
  if (spentEp) {
    over(config.perEpisode.totalUsd, spentEp.total, `Strop na díl ${episodeId}`);
    over(config.perEpisode[key], spentEp.byService[service], `Strop na díl ${episodeId} – ${SERVICE_LABELS[service]}`);
  }
  const s = input.scope ?? {};
  const lim = config.limits;
  const tooMany = (value: number | undefined, max: number | null, what: string) => {
    if (value !== undefined && max !== null && value > max) reasons.push(`${what}: ${value} > limit ${max}`);
  };
  tooMany(s.scenes, lim.maxScenes, "Počet scén");
  tooMany(s.lines, lim.maxLines, "Počet replik");
  tooMany(s.chars, lim.maxChars, "Znaků k namluvení");
  tooMany(s.images, lim.maxImages, "Nových obrázků");

  let action: BudgetAction = "proceed";
  if (reasons.length) {
    if (config.mode === "off") action = "warn";
    else if (config.mode === "fallback" && input.hasFallback) action = "fallback";
    else action = "block";
  }
  const label = SERVICE_LABELS[service];
  const head = `Rozpočet – ${label}${episodeId ? ` (${episodeId})` : ""}`;
  const message =
    action === "proceed"
      ? `${head}: odhad ${fmt(est, currency)} v limitu.`
      : action === "warn"
        ? `${head}: ${reasons.join("; ")} – rozpočet je vypnutý (BUDGET_MODE=off), pokračuji.`
        : action === "fallback"
          ? `${head}: ${reasons.join("; ")} → přepínám na ${FALLBACK_LABELS[service]}.`
          : `${head}: ${reasons.join("; ")} → krok zastaven${config.mode === "fallback" ? " (levnější režim není k dispozici)" : " (BUDGET_MODE=block)"}. Uprav config/operations.json › budget, nebo počkej na další den.`;
  return {
    service,
    episodeId,
    action,
    estimate: Math.round(est * 10_000) / 10_000,
    currency,
    day,
    reasons,
    notes,
    message,
    spent: { day: spentDay, episode: spentEp },
  };
}
