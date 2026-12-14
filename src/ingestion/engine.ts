import { z } from "zod";
import type { Contribution, ExternalSourceTally, Milestone, VotingRound } from "../domain";
import { assertRoundOpen, makeContribution, recordInteraction } from "../economy/contributions";
import { postToTreasury } from "../economy/treasury";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { castVote } from "../voting/voting-service";
import { updateMilestones } from "../world-state";
import type { IngestionSource } from "./config";
import type { IngestionBatch, VotesIngestionProvider } from "./types";

/*
 * Napojení hlasování na reálný svět – přepočet dávky na body do kasy (krok 6).
 *
 *   události (events)        → stejné služby jako dashboard: castVote / recordInteraction
 *                              (limity, ochrana proti duplicitě, osobní konta fanoušků);
 *                              idempotence přes requestId „<zdroj>:<id události>“
 *   souhrnná čísla           → rozdíl proti poslednímu importu × body z economy.json × multiplier zdroje
 *   (votes, interactions)      → příspěvky od „ext.<zdroj>“ (kasa, milníky, pointsByType)
 *                              + hlasy do průběžného výsledku s vahou voteWeight
 *
 * Stejná dávka (batchId) se nezapočte dvakrát; v režimu „cumulative“ se opakovaný import
 * stejných součtů započte jako nula a oprava dolů body ubere (kind „adjustment“).
 */

export interface IngestionEventResult {
  id: string;
  type: string;
  status: "applied" | "duplicate" | "rejected";
  reason: string | null;
}

export interface IngestionResult {
  roundId: string;
  source: string;
  label: string;
  provider: string;
  batchId: string;
  mode: "cumulative" | "delta";
  duplicate: boolean;
  /** Body do kasy ze souhrnných čísel (může být záporné při opravě). */
  pointsDelta: number;
  /** Body z jednotlivých událostí (hlasy, interakce). */
  eventPoints: number;
  votesDelta: Record<string, number>;
  interactionsDelta: Record<string, number>;
  events: IngestionEventResult[];
  totals: ExternalSourceTally | null;
  treasuryBalance: number;
  reachedMilestones: Milestone[];
  warnings: string[];
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const MAX_BATCH_LOG = 50;

export function resolveSource(ctx: Pick<ServiceContext, "config">, source: string | undefined): { id: string; rule: IngestionSource } {
  const cfg = ctx.config.production.ingestion;
  const id = (source ?? cfg.defaultSource).toLowerCase();
  const rule = cfg.sources[id];
  if (rule) return { id, rule };
  if (!cfg.allowUnknownSources) {
    throw new AppError(`Neznámý zdroj „${id}“. Povolené: ${Object.keys(cfg.sources).join(", ")} (config/production.json › ingestion.sources).`, 400, "unknown_source");
  }
  return { id, rule: { label: id, kind: "social", multiplier: 1, voteWeight: 1, maxPointsPerRound: null } };
}

/** Uživatel z externího zdroje: u vlastního webu ID jak je, jinak s prefixem zdroje (youtube.jana). */
const externalUserId = (source: string, kind: IngestionSource["kind"], userId: string) =>
  (kind === "web" ? userId : `${source}.${userId}`).replace(/[^\p{L}\p{N}_.-]/gu, "_").slice(0, 64);

/** Započte jednu dávku. Volat pod zámkem aplikace (zápisy jsou sériové). */
export async function ingestBatch(ctx: ServiceContext, batch: IngestionBatch, provider = "api"): Promise<IngestionResult> {
  const at = nowIso(ctx);
  const { id: source, rule } = resolveSource(ctx, batch.source);
  const economy = ctx.config.economy;
  const warnings: string[] = [];

  const world0 = await ctx.repo.getWorld();
  const roundId = batch.roundId ?? world0.activeRoundId;
  if (!roundId) throw conflict("Není otevřené žádné hlasovací kolo – import nemá kam zapsat.", "no_round");
  const round0 = await ctx.repo.getRound(roundId);
  if (!round0) throw notFound(`Hlasovací kolo ${roundId}`);
  assertRoundOpen(round0, roundId, at);

  const batchId = batch.batchId ?? `${provider}-${at}`;
  const existing0 = (round0.external ?? []).find((s) => s.source === source);
  if (batch.batchId && existing0?.batches.some((b) => b.batchId === batch.batchId)) {
    return {
      roundId,
      source,
      label: rule.label,
      provider,
      batchId,
      mode: batch.mode,
      duplicate: true,
      pointsDelta: 0,
      eventPoints: 0,
      votesDelta: {},
      interactionsDelta: {},
      events: [],
      totals: existing0,
      treasuryBalance: world0.treasury.balance,
      reachedMilestones: [],
      warnings: [`Dávka ${batch.batchId} ze zdroje ${source} už byla započtena – nic se nezměnilo.`],
    };
  }

  // ── 1. jednotlivé události (vlastní web / API) ──
  const events: IngestionEventResult[] = [];
  const reached: Milestone[] = [];
  let eventPoints = 0;
  for (const ev of batch.events) {
    const userId = externalUserId(source, rule.kind, ev.userId);
    try {
      if (ev.type === "vote") {
        if (!ev.optionId) throw new AppError("Hlas bez optionId.", 400, "invalid_option");
        if (!round0.options.some((o) => o.id === ev.optionId)) throw new AppError(`Možnost ${ev.optionId} v kole není.`, 400, "invalid_option");
        const r = await castVote(ctx, roundId, { voterId: userId, optionId: ev.optionId, boost: ev.boost ?? 0, displayName: ev.displayName });
        eventPoints += (economy.interactions.vote?.points ?? 0) + r.vote.boost * economy.boost.treasuryPointsPerBoost;
        reached.push(...r.reachedMilestones);
      } else {
        const r = await recordInteraction(ctx, roundId, { userId, type: ev.type, requestId: `${source}:${ev.id}`.slice(0, 128), displayName: ev.displayName, note: ev.note });
        if (r.duplicate) {
          events.push({ id: ev.id, type: ev.type, status: "duplicate", reason: "už započteno" });
          continue;
        }
        eventPoints += r.contribution.points;
        reached.push(...r.reachedMilestones);
      }
      events.push({ id: ev.id, type: ev.type, status: "applied", reason: null });
    } catch (err) {
      if (!(err instanceof AppError) && !(err instanceof z.ZodError)) throw err;
      const code = err instanceof AppError ? err.code : "invalid_event";
      const dup = code === "already_voted" || code === "already_voted_session" || code === "duplicate_interaction";
      const reason = err instanceof z.ZodError ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : err.message;
      events.push({ id: ev.id, type: ev.type, status: dup ? "duplicate" : "rejected", reason });
    }
  }

  // ── 2. souhrnná čísla ──
  const round = (await ctx.repo.getRound(roundId))!;
  let world = await ctx.repo.getWorld();
  const prev = (round.external ?? []).find((s) => s.source === source);
  const prevVotes = prev?.votes ?? {};
  const prevInter = prev?.interactions ?? {};
  const votesDelta: Record<string, number> = {};
  const interactionsDelta: Record<string, number> = {};
  const nextVotes: Record<string, number> = { ...prevVotes };
  const nextInter: Record<string, number> = { ...prevInter };

  for (const [opt, n] of Object.entries(batch.votes)) {
    if (!round.options.some((o) => o.id === opt)) {
      warnings.push(`Možnost ${opt} v kole neexistuje – hlasy (${n}) vynechány.`);
      continue;
    }
    const d = batch.mode === "cumulative" ? n - (prevVotes[opt] ?? 0) : n;
    nextVotes[opt] = Math.max(0, (prevVotes[opt] ?? 0) + d);
    if (d) votesDelta[opt] = d;
  }
  for (const [type, n] of Object.entries(batch.interactions)) {
    if (type === "vote") {
      warnings.push("Hlasy patří do „votes“ (podle možností), ne do interakcí – vynecháno.");
      continue;
    }
    if (!economy.interactions[type]) {
      warnings.push(`Typ interakce „${type}“ není v config/economy.json – vynechán (${n}).`);
      continue;
    }
    const d = batch.mode === "cumulative" ? n - (prevInter[type] ?? 0) : n;
    nextInter[type] = Math.max(0, (prevInter[type] ?? 0) + d);
    if (d) interactionsDelta[type] = d;
  }

  // Body: rozdíl × body z economy.json × multiplier zdroje, se stropem zdroje za kolo.
  const contributions: Contribution[] = [];
  const userId = `ext.${source}`.slice(0, 64);
  let pointsSoFar = prev?.points ?? 0;
  let pointsDelta = 0;
  const post = (type: string, count: number, label: string) => {
    let pts = r2(count * (economy.interactions[type]?.points ?? 0) * rule.multiplier);
    if (pts > 0 && rule.maxPointsPerRound !== null) {
      const room = Math.max(0, rule.maxPointsPerRound - pointsSoFar);
      if (pts > room) {
        warnings.push(`Strop zdroje ${rule.label} (${rule.maxPointsPerRound} b./kolo): z ${pts} b. za „${label}“ započteno ${r2(room)}.`);
        pts = r2(room);
      }
    }
    if (pts < 0) pts = Math.max(pts, -pointsSoFar); // oprava dolů ubere nejvýš to, co zdroj přinesl
    if (pts === 0) return;
    pointsSoFar = r2(pointsSoFar + pts);
    pointsDelta = r2(pointsDelta + pts);
    const contribution = makeContribution({
      type,
      userId,
      at,
      points: pts,
      requestId: `${source}:${batchId}:${type}`.slice(0, 128),
      note: `${rule.label}: ${label} ${count > 0 ? "+" : ""}${count}`,
    });
    contributions.push(contribution);
    world = postToTreasury(world, {
      delta: pts,
      kind: pts > 0 ? "contribution" : "adjustment",
      reason: `${pts > 0 ? "Import" : "Oprava importu"} ${rule.label}: ${label} ${count > 0 ? "+" : ""}${count}`,
      at,
      episode: round.forEpisode,
      refId: round.id,
    });
  };
  const totalVotesDelta = Object.values(votesDelta).reduce((a, b) => a + b, 0);
  if (totalVotesDelta) post("vote", totalVotesDelta, "hlasy");
  for (const [type, d] of Object.entries(interactionsDelta)) post(type, d, economy.interactions[type]!.label.toLowerCase());

  const hasAggregates = Object.keys(batch.votes).length > 0 || Object.keys(batch.interactions).length > 0;
  let totals: ExternalSourceTally | null = prev ?? null;
  if (hasAggregates || batch.events.length) {
    totals = {
      source,
      label: rule.label,
      votes: nextVotes,
      interactions: nextInter,
      voteWeight: rule.voteWeight,
      points: pointsSoFar,
      batches: [
        ...(prev?.batches ?? []),
        {
          batchId,
          at,
          mode: batch.mode,
          provider,
          pointsDelta: r2(pointsDelta + eventPoints),
          votesDelta: totalVotesDelta,
          note: [batch.note, batch.events.length ? `${events.filter((e) => e.status === "applied").length}/${batch.events.length} událostí` : null].filter(Boolean).join(" · "),
        },
      ].slice(-MAX_BATCH_LOG),
      updatedAt: at,
    };
    const { world: updated, reached: r } = updateMilestones(world, at);
    world = updated;
    reached.push(...r);
    const others = (round.external ?? []).filter((s) => s.source !== source);
    const nextRound: VotingRound = { ...round, contributions: [...round.contributions, ...contributions], external: [...others, totals] };
    await ctx.repo.commit({ world, rounds: [nextRound] });
  }

  return {
    roundId,
    source,
    label: rule.label,
    provider,
    batchId,
    mode: batch.mode,
    duplicate: false,
    pointsDelta,
    eventPoints: r2(eventPoints),
    votesDelta,
    interactionsDelta,
    events,
    totals,
    treasuryBalance: world.treasury.balance,
    reachedMilestones: reached,
    warnings,
  };
}

/** Načte dávky z provideru a postupně je započte. */
export async function ingestFromProvider(ctx: ServiceContext, provider: VotesIngestionProvider): Promise<IngestionResult[]> {
  const batches = await provider.collect();
  const results: IngestionResult[] = [];
  for (const b of batches) results.push(await ingestBatch(ctx, b, provider.kind === "manual" ? "manual" : provider.name));
  return results;
}
