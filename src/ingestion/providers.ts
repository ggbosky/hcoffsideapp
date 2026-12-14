import { readFile } from "node:fs/promises";
import { AppError } from "../shared/errors";
import { normalizeBatches, type NormalizeDefaults } from "./normalize";
import { IngestionBatchSchema, METRIC_ALIASES, type IngestionBatch, type IngestionBatchInput, type VotesIngestionProvider } from "./types";

/**
 * a) WebhookOrFileProvider – hlasy a interakce z JSON souboru (export ze sítě / vlastního webu),
 *    z HTTP endpointu (GET, JSON) nebo z těla webhooku (POST /api/ingest/webhook).
 *    Formát viz ingestion/normalize.ts – kanonická dávka, seznam událostí i „plochý“ export.
 */
export class WebhookOrFileProvider implements VotesIngestionProvider {
  readonly kind = "webhook-file" as const;
  readonly name: string;

  private constructor(
    private readonly read: () => Promise<unknown>,
    private readonly defaults: NormalizeDefaults,
    label: string,
  ) {
    this.name = label;
  }

  /** JSON soubor (export, záloha, ručně připravená data). */
  static fromFile(file: string, defaults: NormalizeDefaults = {}): WebhookOrFileProvider {
    return new WebhookOrFileProvider(
      async () => {
        let text: string;
        try {
          text = await readFile(file, "utf8");
        } catch (err) {
          throw new AppError(`Soubor importu nelze přečíst (${file}): ${(err as Error).message}`, 400, "ingest_file_unreadable");
        }
        try {
          return JSON.parse(text);
        } catch (err) {
          throw new AppError(`Soubor importu není platný JSON (${file}): ${(err as Error).message}`, 400, "invalid_ingest_payload");
        }
      },
      defaults,
      `file:${file}`,
    );
  }

  /** HTTP endpoint vracející JSON (vlastní web/API, export z nástroje pro sociální sítě). */
  static fromUrl(
    url: string,
    defaults: NormalizeDefaults = {},
    opts: { timeoutSec?: number; headers?: Record<string, string>; fetch?: typeof fetch } = {},
  ): WebhookOrFileProvider {
    const doFetch = opts.fetch ?? fetch;
    return new WebhookOrFileProvider(
      async () => {
        let res: Response;
        try {
          res = await doFetch(url, { headers: { accept: "application/json", ...opts.headers }, signal: AbortSignal.timeout((opts.timeoutSec ?? 20) * 1000) });
        } catch (err) {
          throw new AppError(`Endpoint ${url} nedostupný: ${(err as Error).message}`, 502, "ingest_fetch_failed");
        }
        if (!res.ok) throw new AppError(`Endpoint ${url} vrátil HTTP ${res.status}.`, 502, "ingest_fetch_failed");
        try {
          return await res.json();
        } catch {
          throw new AppError(`Endpoint ${url} nevrátil JSON.`, 502, "invalid_ingest_payload");
        }
      },
      defaults,
      `url:${new URL(url).host}`,
    );
  }

  /** Tělo webhooku (už načtené serverem). */
  static fromPayload(payload: unknown, defaults: NormalizeDefaults = {}): WebhookOrFileProvider {
    return new WebhookOrFileProvider(async () => payload, defaults, "webhook");
  }

  async collect(): Promise<IngestionBatch[]> {
    return normalizeBatches(await this.read(), this.defaults);
  }
}

export interface ManualEntry {
  source?: string;
  roundId?: string;
  /** Hlasy podle možností, např. { A: 30, B: 12 }. */
  votes?: Record<string, number>;
  /** Interakce podle typu z economy.json, např. { like: 120, comment: 14 }. */
  interactions?: Record<string, number>;
  /** cumulative (výchozí) = zadávám SOUČTY za kolo (úprava = nové součty), delta = přírůstek. */
  mode?: "cumulative" | "delta";
  note?: string;
  by?: string;
}

/**
 * b) ManualBatchProvider – rychlé ruční zadání souhrnných interakcí za kolo (dashboard, CLI),
 *    když síť nemá použitelné API. Výchozí režim „cumulative“: zadávají se aktuální součty
 *    a opakované zadání (oprava) započte jen rozdíl.
 */
export class ManualBatchProvider implements VotesIngestionProvider {
  readonly kind = "manual" as const;
  readonly name = "manual";
  private readonly entries: IngestionBatchInput[] = [];

  constructor(private readonly now: () => string = () => new Date().toISOString()) {}

  add(entry: ManualEntry): this {
    const at = this.now();
    const votes = Object.fromEntries(Object.entries(entry.votes ?? {}).map(([k, v]) => [k.trim().toUpperCase(), v]));
    this.entries.push({
      source: entry.source ?? "manual",
      roundId: entry.roundId,
      mode: entry.mode ?? "cumulative",
      collectedAt: at,
      votes,
      interactions: Object.fromEntries(
        Object.entries(entry.interactions ?? {}).map(([k, v]) => {
          const key = k.trim().toLowerCase();
          return [METRIC_ALIASES[key] ?? key, v];
        }),
      ),
      note: [entry.note, entry.by ? `zadal ${entry.by}` : null].filter(Boolean).join(" · ") || undefined,
    });
    return this;
  }

  async collect(): Promise<IngestionBatch[]> {
    return this.entries.map((e, i) => {
      const parsed = IngestionBatchSchema.safeParse(e);
      if (!parsed.success) throw new AppError(`Ruční zadání ${i + 1} je neplatné: ${parsed.error.issues.map((x) => x.message).join("; ")}`, 400, "invalid_ingest_payload");
      return parsed.data;
    });
  }
}

/**
 * CLI: `ingest-manual instagram like=120 comment=14 A=30 B=12` → ManualEntry.
 * Písmena A–D jsou hlasy, ostatní klíče typy interakcí (aliasy jako likes/followers fungují).
 */
export function parseManualArgs(args: string[]): Pick<ManualEntry, "votes" | "interactions"> {
  const votes: Record<string, number> = {};
  const interactions: Record<string, number> = {};
  for (const a of args) {
    const m = /^([A-Za-z_]+)=(\d+)$/.exec(a.trim());
    if (!m) throw new AppError(`Neplatný údaj „${a}“ – čekám klíč=číslo, např. like=120 nebo A=30.`, 400, "invalid_ingest_payload");
    const key = m[1]!;
    const n = Number(m[2]);
    if (/^[A-Da-d]$/.test(key)) votes[key.toUpperCase()] = n;
    else interactions[key.toLowerCase()] = n;
  }
  return { votes, interactions };
}
