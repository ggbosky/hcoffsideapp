import type { BudgetLedger } from "../budget/ledger";
import type { EpisodeScript, PipelineRun, VotingRound } from "../domain";
import { stepTimings } from "../reporting/episode-report";
import { tallyVotes } from "../voting/tally";
import type { EpisodeMetrics, Intervention, InterventionArea, RoundMetrics } from "./schema";

/* Čisté výpočty metrik – bez I/O, aby šly snadno testovat a znovu spočítat kdykoli. */

const r2 = (n: number) => Math.round(n * 100) / 100;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
/** Automatické spouštěče – jejich opakování není ruční zásah. */
const AUTOMATED = new Set(["cron", "ci", "scheduler", "auto"]);

export function computeRoundMetrics(round: VotingRound, c: { sourceEpisodeId: string | null; now: string }): RoundMetrics {
  const tally = round.result?.tally ?? tallyVotes(round);
  const totalWeight = tally.reduce((s, t) => s + t.weight, 0);
  const extVotes = (round.external ?? []).reduce((s, src) => s + Object.values(src.votes).reduce((a, b) => a + b, 0), 0);
  const byType: Record<string, number> = {};
  const bySource: Record<string, number> = {};
  const interactions: Record<string, number> = {};
  let boostPoints = 0;
  for (const ct of round.contributions) {
    byType[ct.type] = r2((byType[ct.type] ?? 0) + ct.points);
    const src = ct.userId.startsWith("ext.") ? ct.userId : "app";
    bySource[src] = r2((bySource[src] ?? 0) + ct.points);
    if (ct.type === "boost") boostPoints += ct.points;
    // Interakce z aplikace (externí jsou v round.external jako součty).
    if (ct.type !== "vote" && ct.type !== "boost" && !ct.userId.startsWith("ext.")) interactions[ct.type] = (interactions[ct.type] ?? 0) + 1;
  }
  for (const src of round.external ?? []) {
    for (const [type, n] of Object.entries(src.interactions)) interactions[type] = (interactions[type] ?? 0) + n;
  }
  const points = r2(round.contributions.reduce((s, ct) => s + ct.points, 0));
  const winnerId = round.result?.winnerOptionId ?? null;
  const options = round.options.map((o) => {
    const t = tally.find((x) => x.optionId === o.id);
    return {
      optionId: o.id,
      label: o.label,
      cost: o.cost,
      votes: t?.votes ?? 0,
      weight: t?.weight ?? 0,
      share: totalWeight > 0 ? r3((t?.weight ?? 0) / totalWeight) : 0,
      won: o.id === winnerId,
    };
  });
  const sorted = [...options].sort((a, b) => b.share - a.share);
  const winner = winnerId ? options.find((o) => o.optionId === winnerId)! : null;
  const appVotes = round.votes.length;
  const interactionCount = Object.values(interactions).reduce((a, b) => a + b, 0);
  const closedAt = round.result?.decidedAt ?? null;
  const ev = round.result;
  const winnerCost = ev?.cost ?? null;
  return {
    roundId: round.id,
    forEpisode: round.forEpisode,
    question: round.question,
    status: round.status,
    openedAt: round.openedAt,
    closedAt,
    durationHours: closedAt ? r2((Date.parse(closedAt) - Date.parse(round.openedAt)) / 3_600_000) : null,
    sourceEpisodeId: c.sourceEpisodeId,
    votes: { app: appVotes, external: extVotes, total: appVotes + extVotes },
    voters: new Set(round.votes.map((v) => v.voterId)).size,
    totalWeight,
    boostPoints: r2(boostPoints),
    points: { total: points, byType, bySource },
    interactions,
    actions: appVotes + extVotes + interactionCount,
    options,
    winner: winner ? { optionId: winner.optionId, label: winner.label, share: winner.share } : null,
    margin: winnerId && sorted.length > 1 ? r3(Math.max(0, winner!.share - (sorted.find((o) => o.optionId !== winnerId)?.share ?? 0))) : null,
    outcome: ev?.outcome ?? null,
    shortfall: ev?.shortfall ?? null,
    costCoverage: ev && winnerCost ? r2(Math.min(10, ev.balanceBefore / winnerCost)) : ev ? 1 : null,
    recordedAt: c.now,
    removedAt: null,
  };
}

/**
 * Ruční zásahy odvozené z historie běhu: opakování kroku po chybě (spuštěné člověkem, ne plánovačem)
 * a zamítnutí balíčku. Každé opakování = jeden zásah v oblasti daného kroku.
 */
export function deriveInterventions(run: PipelineRun | null, episodeId: string): Intervention[] {
  if (!run) return [];
  const out: Intervention[] = [];
  const failed = new Set<string>();
  run.history.forEach((e, i) => {
    if (!e.step) return;
    if (e.event === "failed") failed.add(e.step);
    else if (e.event === "started" && failed.has(e.step)) {
      failed.delete(e.step);
      if (!AUTOMATED.has(e.trigger ?? "")) {
        out.push({ id: `${run.id}-r${i}`, at: e.at, kind: "retry", area: e.step as InterventionArea, episodeId, roundId: run.roundId, by: e.trigger, note: `Znovu spuštěno po chybě: ${e.note}`.trim(), derived: true });
      }
    } else if (e.event === "done") failed.delete(e.step);
    if (e.event === "rejected") {
      out.push({ id: `${run.id}-x${i}`, at: e.at, kind: "rejection", area: "approval", episodeId, roundId: run.roundId, by: e.trigger, note: e.note, derived: true });
    }
  });
  return out;
}

export interface EpisodeMetricsInput {
  episode: EpisodeScript;
  run: PipelineRun | null;
  basedOnRound: VotingRound | null;
  /** Kolo otevřené cliffhangerem dílu (odezva). */
  nextRound: VotingRound | null;
  ledger: BudgetLedger | null;
  /** Všechny zásahy k dílu (uložené i odvozené). */
  interventions: readonly Intervention[];
  targetSec: number;
  now: string;
}

export function computeEpisodeMetrics(x: EpisodeMetricsInput): EpisodeMetrics {
  const ep = x.episode;
  const timings = stepTimings(x.run);
  const video = ep.video?.full?.durationSeconds ?? null;
  const audio = ep.audio?.totalDurationSeconds ?? null;
  const durationSec = video ?? audio ?? null;
  const cost = { total: 0, llm: 0, tts: 0, images: 0 };
  for (const e of x.ledger?.entries ?? []) {
    if (e.episodeId !== ep.id) continue;
    cost[e.service] += e.amount;
    cost.total += e.amount;
  }
  for (const k of Object.keys(cost) as (keyof typeof cost)[]) cost[k] = Math.round(cost[k] * 10_000) / 10_000;
  const budgetFallbacks = (x.ledger?.decisions ?? []).filter((d) => d.episodeId === ep.id && (d.action === "fallback" || d.action === "block")).length;
  const byKind: Record<string, number> = {};
  for (const i of x.interventions) byKind[i.kind] = (byKind[i.kind] ?? 0) + 1;
  const winner = x.basedOnRound?.result ? computeRoundMetrics(x.basedOnRound, { sourceEpisodeId: null, now: x.now }).winner : null;
  const response = x.nextRound ? computeRoundMetrics(x.nextRound, { sourceEpisodeId: ep.id, now: x.now }) : null;
  const events = ep.community?.events ?? [];
  return {
    episodeId: ep.id,
    episodeNumber: ep.episodeNumber,
    title: ep.title,
    generator: { mode: ep.generatedBy.mode, model: ep.generatedBy.model, note: ep.generatedBy.note },
    fromRoundId: ep.basedOn.roundId,
    winnerLabel: ep.basedOn.winningLabel,
    winnerShare: winner?.share ?? null,
    outcome: ep.basedOn.outcome,
    shortfall: x.basedOnRound?.result?.shortfall ?? 0,
    community: { events: events.length, incorporated: events.filter((e) => e.incorporated).length, libraryItems: ep.community?.libraryIds.length ?? 0 },
    qaWarnings: ep.qa.warnings.length,
    durationSec: durationSec !== null ? r2(durationSec) : r2(ep.estimatedDurationSec),
    durationSource: video !== null ? "video" : audio !== null ? "audio" : "estimate",
    targetSec: x.targetSec,
    lengthDeviationPct: x.targetSec > 0 ? r2((((durationSec ?? ep.estimatedDurationSec) - x.targetSec) / x.targetSec) * 100) : null,
    pacingScore: ep.pacing?.score ?? null,
    pipeline: {
      stage: x.run?.stage ?? "script_ready",
      workSec: timings.workSec,
      wallSec: timings.wallSec,
      failures: (x.run?.history ?? []).filter((e) => e.event === "failed").length,
      steps: timings.steps.filter((s) => s.attempts > 0 || s.totalSec > 0).map((s) => ({ step: s.step, status: s.status, attempts: s.attempts, totalSec: s.totalSec })),
      published: Boolean(x.run?.publication),
      live: Boolean(x.run?.publication && !x.run.publication.dryRun),
    },
    gate: { video: ep.qualityGate?.video?.status ?? null, package: ep.qualityGate?.package?.status ?? null },
    cost,
    budgetFallbacks,
    response: {
      roundId: x.nextRound?.id ?? null,
      actions: response?.actions ?? null,
      votes: response?.votes.total ?? null,
      closed: x.nextRound?.status === "closed",
    },
    interventions: { total: x.interventions.length, byKind },
    recordedAt: x.now,
    removedAt: null,
  };
}
