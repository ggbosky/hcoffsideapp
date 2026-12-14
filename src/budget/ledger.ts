import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

/*
 * Evidence útraty placených služeb (DATA_DIR/budget-ledger.json).
 * Útrata je skutečnost – reset dat ani návrat na zálohu ji nemažou (rozpočet se nedá „vrátit“).
 */

export const BUDGET_SERVICES = ["llm", "tts", "images"] as const;
export type BudgetService = (typeof BUDGET_SERVICES)[number];

export const SERVICE_LABELS: Record<BudgetService, string> = {
  llm: "Scénář (LLM)",
  tts: "Hlasy (TTS)",
  images: "Obrázky",
};

export const SpendEntrySchema = z.object({
  id: z.string(),
  at: z.string(),
  /** Kalendářní den v časovém pásmu rozpočtu (YYYY-MM-DD). */
  day: z.string(),
  environment: z.string(),
  episodeId: z.string().nullable(),
  service: z.enum(BUDGET_SERVICES),
  provider: z.string(),
  amount: z.number().min(0),
  quantity: z.number().min(0),
  unit: z.string(),
  note: z.string(),
});

/** Rozhodnutí rozpočtu (přepnutí na levnější režim, zastavení) – pro přehled a historii. */
export const BudgetDecisionSchema = z.object({
  at: z.string(),
  episodeId: z.string().nullable(),
  service: z.enum(BUDGET_SERVICES),
  action: z.enum(["proceed", "fallback", "block", "warn"]),
  estimate: z.number(),
  reasons: z.array(z.string()),
  message: z.string(),
});

export const BudgetLedgerSchema = z.object({
  version: z.literal(1),
  currency: z.string(),
  entries: z.array(SpendEntrySchema),
  decisions: z.array(BudgetDecisionSchema),
});

export type SpendEntry = z.infer<typeof SpendEntrySchema>;
export type BudgetDecisionRecord = z.infer<typeof BudgetDecisionSchema>;
export type BudgetLedger = z.infer<typeof BudgetLedgerSchema>;

export const LEDGER_FILE = "budget-ledger.json";
const DECISIONS_LIMIT = 300;

export const emptyLedger = (currency: string): BudgetLedger => ({ version: 1, currency, entries: [], decisions: [] });

export async function readLedger(dataDir: string, currency: string): Promise<BudgetLedger> {
  const file = path.join(dataDir, LEDGER_FILE);
  if (!existsSync(file)) return emptyLedger(currency);
  const parsed = BudgetLedgerSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`Neplatná evidence rozpočtu ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export async function writeLedger(dataDir: string, ledger: BudgetLedger): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, LEDGER_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  const trimmed = { ...ledger, decisions: ledger.decisions.slice(-DECISIONS_LIMIT) };
  await writeFile(tmp, `${JSON.stringify(BudgetLedgerSchema.parse(trimmed), null, 2)}\n`, "utf8");
  await rename(tmp, file);
}

/** Kalendářní den (YYYY-MM-DD) v daném časovém pásmu. */
export function dayIn(iso: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

export interface SpendTotals {
  total: number;
  byService: Record<BudgetService, number>;
}

export function sumEntries(entries: SpendEntry[]): SpendTotals {
  const byService: Record<BudgetService, number> = { llm: 0, tts: 0, images: 0 };
  for (const e of entries) byService[e.service] += e.amount;
  for (const k of BUDGET_SERVICES) byService[k] = round4(byService[k]);
  return { total: round4(byService.llm + byService.tts + byService.images), byService };
}

export const spentOnDay = (ledger: BudgetLedger, day: string) => sumEntries(ledger.entries.filter((e) => e.day === day));
export const spentOnEpisode = (ledger: BudgetLedger, episodeId: string) => sumEntries(ledger.entries.filter((e) => e.episodeId === episodeId));
