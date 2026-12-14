import { z } from "zod";
import { AppError } from "../shared/errors";
import { IngestionBatchSchema, METRIC_ALIASES, VOTE_KEYS, type IngestionBatch } from "./types";

/*
 * Normalizace vstupu z webhooku / souboru / HTTP endpointu na IngestionBatch[].
 * Přijímá:
 *   - kanonickou dávku  { source, batchId, mode, votes: {A: 12}, interactions: {like: 40}, events: [...] }
 *   - více dávek        [ {...}, {...} ]  nebo  { batches: [ ... ] }
 *   - seznam událostí   [ { id, type, userId, optionId? }, ... ]  (export z vlastního webu)
 *   - plochý export     { source: "instagram", likes: 120, comments: 14, shares: 3, poll: { A: 30, B: 12 } }
 *     (názvy metrik se převedou: likes → like, followers → follow, reposts → share…)
 */

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const looksLikeEvent = (v: unknown) => isObject(v) && typeof v.type === "string" && (typeof v.userId === "string" || typeof v.userId === "number");
const metricKey = (k: string) => k.trim().toLowerCase().replace(/[\s-]+/g, "_");

export interface NormalizeDefaults {
  source?: string;
  roundId?: string;
  mode?: "cumulative" | "delta";
}

export function normalizeBatches(raw: unknown, defaults: NormalizeDefaults = {}): IngestionBatch[] {
  let items: unknown[];
  if (Array.isArray(raw)) items = raw.length && raw.every(looksLikeEvent) ? [{ events: raw }] : raw;
  else if (isObject(raw) && Array.isArray(raw.batches)) items = raw.batches;
  else if (isObject(raw)) items = [raw];
  else throw new AppError("Neplatná data importu: čekám JSON objekt nebo pole.", 400, "invalid_ingest_payload");
  if (!items.length) throw new AppError("Import neobsahuje žádnou dávku.", 400, "invalid_ingest_payload");
  return items.map((item, i) => normalizeOne(item, defaults, i));
}

function normalizeOne(item: unknown, defaults: NormalizeDefaults, index: number): IngestionBatch {
  if (!isObject(item)) throw new AppError(`Dávka ${index + 1}: čekám JSON objekt.`, 400, "invalid_ingest_payload");
  const out: Record<string, unknown> = {
    source: item.source ?? item.platform ?? item.network ?? defaults.source,
    batchId: item.batchId ?? item.batch_id ?? item.id,
    roundId: item.roundId ?? item.round_id ?? defaults.roundId,
    collectedAt: item.collectedAt ?? item.collected_at ?? item.date,
    mode: item.mode ?? defaults.mode,
    note: item.note,
    events: Array.isArray(item.events) ? item.events.map((e) => (isObject(e) ? { ...e, id: e.id !== undefined ? String(e.id) : e.id, userId: e.userId !== undefined ? String(e.userId) : e.userId } : e)) : undefined,
  };
  if (out.batchId !== undefined) out.batchId = String(out.batchId);

  // Hlasy: { votes: { A: 3 } } / { poll: [ { option: "A", votes: 3 } ] }
  const votes: Record<string, unknown> = {};
  for (const key of Object.keys(item)) {
    if (!VOTE_KEYS.includes(metricKey(key))) continue;
    const v = item[key];
    if (isObject(v)) for (const [opt, n] of Object.entries(v)) votes[opt.trim().toUpperCase()] = isObject(n) ? (n.votes ?? n.count) : n;
    else if (Array.isArray(v)) {
      for (const e of v) {
        if (!isObject(e)) continue;
        const opt = String(e.optionId ?? e.option ?? e.id ?? "").trim().toUpperCase();
        if (opt) votes[opt] = e.votes ?? e.count ?? e.value;
      }
    }
  }
  out.votes = votes;

  // Interakce: { interactions: { likes: 4 } } i ploché { likes: 4, comments: 2 }
  const interactions: Record<string, unknown> = {};
  const addMetric = (k: string, v: unknown) => {
    const key = METRIC_ALIASES[metricKey(k)] ?? metricKey(k);
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    interactions[key] = (Number(interactions[key] ?? 0) || 0) + n;
  };
  if (isObject(item.interactions)) for (const [k, v] of Object.entries(item.interactions)) addMetric(k, v);
  if (isObject(item.metrics)) for (const [k, v] of Object.entries(item.metrics)) addMetric(k, v);
  for (const [k, v] of Object.entries(item)) if (metricKey(k) in METRIC_ALIASES && (typeof v === "number" || typeof v === "string")) addMetric(k, v);
  out.interactions = interactions;

  const parsed = IngestionBatchSchema.safeParse(Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)));
  if (!parsed.success) throw new AppError(`Dávka ${index + 1} je neplatná:\n${z.prettifyError(parsed.error)}`, 400, "invalid_ingest_payload");
  return parsed.data;
}
