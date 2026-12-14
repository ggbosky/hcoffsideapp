import { randomUUID } from "node:crypto";
import type { ServiceContext } from "../shared/context";
import { nowIso } from "../shared/context";
import type { ServiceLimits } from "./config";
import type { CostEstimate } from "./estimate";
import { checkBudget, type BudgetDecision, type BudgetScope } from "./guard";
import {
  BUDGET_SERVICES,
  dayIn,
  readLedger,
  SERVICE_LABELS,
  spentOnDay,
  sumEntries,
  writeLedger,
  type BudgetDecisionRecord,
  type BudgetService,
  type SpendEntry,
  type SpendTotals,
} from "./ledger";

export * from "./config";
export * from "./estimate";
export * from "./guard";
export * from "./ledger";

export interface BudgetStatus {
  mode: string;
  environment: string;
  currency: string;
  timezone: string;
  today: string;
  limits: { perEpisode: ServiceLimits; daily: ServiceLimits; scope: { maxScenes: number | null; maxLines: number | null; maxChars: number | null; maxImages: number | null } };
  spentToday: SpendTotals;
  /** Kolik ještě zbývá z denního stropu (null = bez stropu). */
  remainingToday: number | null;
  episodes: { episodeId: string; spent: SpendTotals }[];
  days: { day: string; spent: SpendTotals }[];
  recent: SpendEntry[];
  decisions: BudgetDecisionRecord[];
  totals: SpendTotals;
}

/**
 * Rozpočet aplikace: evidence útraty (budget-ledger.json) + rozhodnutí před placenými kroky.
 * Zápisy běží přes `exclusive` (zámek aplikace), takže souběžné kroky nepřepíšou evidenci.
 */
export class BudgetKeeper {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly exclusive: <T>(fn: () => Promise<T>) => Promise<T>,
  ) {}

  private get cfg() {
    return this.ctx.config.operations.budget;
  }
  private get currency() {
    return this.ctx.config.production.costs.currency;
  }

  ledger() {
    return readLedger(this.ctx.config.dataDir, this.currency);
  }

  /** Rozhodne o placeném kroku a rozhodnutí (kromě „v limitu“) zapíše do evidence. */
  async check(service: BudgetService, episodeId: string | null, estimate: CostEstimate, opts: { scope?: BudgetScope; hasFallback: boolean }): Promise<BudgetDecision> {
    const decision = checkBudget({
      config: this.cfg,
      ledger: await this.ledger(),
      service,
      episodeId,
      estimate: estimate.amount,
      now: nowIso(this.ctx),
      scope: opts.scope,
      hasFallback: opts.hasFallback,
    });
    if (decision.action !== "proceed" || decision.notes.length) {
      const record: BudgetDecisionRecord = {
        at: nowIso(this.ctx),
        episodeId,
        service,
        action: decision.action,
        estimate: decision.estimate,
        reasons: [...decision.reasons, ...decision.notes],
        message: decision.message,
      };
      await this.exclusive(async () => {
        const l = await this.ledger();
        l.decisions.push(record);
        await writeLedger(this.ctx.config.dataDir, l);
      });
      console.warn(`[rozpočet] ${decision.message}${decision.notes.length ? ` ${decision.notes.join(" ")}` : ""}`);
    }
    return decision;
  }

  /** Zapíše skutečnou útratu kroku (nulové položky se nezapisují). */
  async record(service: BudgetService, episodeId: string | null, cost: CostEstimate): Promise<SpendEntry | null> {
    const amount = cost.amount ?? 0;
    if (amount <= 0) return null;
    const at = nowIso(this.ctx);
    const entry: SpendEntry = {
      id: randomUUID(),
      at,
      day: dayIn(at, this.cfg.timezone),
      environment: this.ctx.config.environment.name,
      episodeId,
      service,
      provider: cost.provider,
      amount,
      quantity: cost.quantity,
      unit: cost.unit,
      note: cost.note,
    };
    await this.exclusive(async () => {
      const l = await this.ledger();
      l.entries.push(entry);
      await writeLedger(this.ctx.config.dataDir, l);
    });
    return entry;
  }

  async status(): Promise<BudgetStatus> {
    const l = await this.ledger();
    const today = dayIn(nowIso(this.ctx), this.cfg.timezone);
    const spentToday = spentOnDay(l, today);
    const byEpisode = new Map<string, SpendEntry[]>();
    const byDay = new Map<string, SpendEntry[]>();
    for (const e of l.entries) {
      if (e.episodeId) byEpisode.set(e.episodeId, [...(byEpisode.get(e.episodeId) ?? []), e]);
      byDay.set(e.day, [...(byDay.get(e.day) ?? []), e]);
    }
    const cap = this.cfg.daily.totalUsd;
    return {
      mode: this.cfg.mode,
      environment: this.ctx.config.environment.name,
      currency: l.currency,
      timezone: this.cfg.timezone,
      today,
      limits: { perEpisode: this.cfg.perEpisode, daily: this.cfg.daily, scope: this.cfg.limits },
      spentToday,
      remainingToday: cap === null ? null : Math.max(0, Math.round((cap - spentToday.total) * 10_000) / 10_000),
      episodes: [...byEpisode].map(([episodeId, entries]) => ({ episodeId, spent: sumEntries(entries) })).sort((a, b) => a.episodeId.localeCompare(b.episodeId)),
      days: [...byDay].map(([day, entries]) => ({ day, spent: sumEntries(entries) })).sort((a, b) => b.day.localeCompare(a.day)).slice(0, 14),
      recent: l.entries.slice(-20).reverse(),
      decisions: l.decisions.slice(-20).reverse(),
      totals: sumEntries(l.entries),
    };
  }
}

export function formatBudgetStatus(s: BudgetStatus): string {
  const money = (n: number | null) => (n === null ? "bez stropu" : `${n.toFixed(2)} ${s.currency}`);
  const lines = [
    `# Rozpočet (${s.environment}, režim ${s.mode})`,
    "",
    `Dnes (${s.today}, ${s.timezone}): utraceno **${money(s.spentToday.total)}** z ${money(s.limits.daily.totalUsd)}${s.remainingToday !== null ? ` · zbývá ${money(s.remainingToday)}` : ""}`,
    "",
    "| Služba | Dnes | Denní strop | Strop na díl |",
    "|---|---|---|---|",
  ];
  const key = { llm: "llmUsd", tts: "ttsUsd", images: "imagesUsd" } as const;
  for (const svc of BUDGET_SERVICES) {
    lines.push(`| ${SERVICE_LABELS[svc]} | ${money(s.spentToday.byService[svc])} | ${money(s.limits.daily[key[svc]])} | ${money(s.limits.perEpisode[key[svc]])} |`);
  }
  lines.push(`| **Celkem** | ${money(s.spentToday.total)} | ${money(s.limits.daily.totalUsd)} | ${money(s.limits.perEpisode.totalUsd)} |`, "");
  const sc = s.limits.scope;
  lines.push(`Limity dílu: scén ≤ ${sc.maxScenes ?? "∞"}, replik ≤ ${sc.maxLines ?? "∞"}, znaků ≤ ${sc.maxChars ?? "∞"}, nových obrázků ≤ ${sc.maxImages ?? "∞"}`, "");
  if (s.episodes.length) {
    lines.push("## Útrata podle dílů", "");
    for (const e of s.episodes) lines.push(`- ${e.episodeId}: ${money(e.spent.total)} (LLM ${e.spent.byService.llm.toFixed(2)}, TTS ${e.spent.byService.tts.toFixed(2)}, obrázky ${e.spent.byService.images.toFixed(2)})`);
    lines.push("");
  }
  if (s.decisions.length) {
    lines.push("## Poslední rozhodnutí rozpočtu", "");
    for (const d of s.decisions.slice(0, 10)) lines.push(`- ${d.at} · ${d.action.toUpperCase()} · ${d.message}`);
    lines.push("");
  }
  lines.push(`Celkem za celou dobu: ${money(s.totals.total)}`);
  return `${lines.join("\n")}\n`;
}
