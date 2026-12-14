import type { FlagValue, Milestone, RoundEvaluation, VotingRound, WorldState } from "../domain";
import { postToTreasury } from "../economy/treasury";

/*
 * Čisté funkce nad stavem světa. Každá vrací NOVÝ objekt (vstup nemění),
 * takže se dají snadno testovat, skládat a uložit jedním atomickým commitem.
 */

/**
 * Odemkne prahové milníky – rozhoduje celkem vybraná částka (`totalRaised`), ne aktuální
 * zůstatek, aby utrácení za rozhodnutí milníky "nezamykalo".
 */
export function updateMilestones(world: WorldState, at: string): { world: WorldState; reached: Milestone[] } {
  const raised = world.treasury.totalRaised;
  const due = world.milestones.filter((m) => !m.reached && m.threshold !== null && raised >= m.threshold);
  if (due.length === 0) return { world, reached: [] };
  return unlockMilestones(world, due.map((m) => m.id), "threshold", at);
}

/** Odemkne konkrétní milníky (např. jako efekt rozhodnutí). Neexistující a již dosažené ignoruje. */
export function unlockMilestones(
  world: WorldState,
  ids: readonly string[],
  unlockedBy: string,
  at: string,
): { world: WorldState; reached: Milestone[] } {
  const wanted = new Set(ids);
  if (!world.milestones.some((m) => wanted.has(m.id) && !m.reached)) return { world, reached: [] };
  const next = structuredClone(world);
  const reached: Milestone[] = [];
  for (const m of next.milestones) {
    if (!wanted.has(m.id) || m.reached) continue;
    m.reached = true;
    m.reachedAtEpisode = next.currentEpisode;
    m.unlockedBy = unlockedBy;
    if (m.unlockFlag) next.flags[m.unlockFlag] = true;
    reached.push(m);
  }
  next.updatedAt = at;
  return { world: next, reached };
}

export function setFlags(world: WorldState, flags: Record<string, FlagValue>, at: string): WorldState {
  if (Object.keys(flags).length === 0) return world;
  const next = structuredClone(world);
  Object.assign(next.flags, flags);
  next.updatedAt = at;
  return next;
}

/**
 * Promítne výsledek Evaluation Engine do světa:
 *  1. odečte z kasy cenu (vítězné volby, nebo nouzového řešení),
 *  2. zaúčtuje případný příjem/výdaj z efektu,
 *  3. nastaví příznaky, odemkne milníky (z efektu i prahové),
 *  4. zapíše záznam do historie rozhodnutí.
 */
export function applyEvaluation(
  world: WorldState,
  round: VotingRound,
  ev: RoundEvaluation,
  at: string,
): { world: WorldState; reached: Milestone[] } {
  const meta = { at, episode: round.forEpisode, refId: round.id };
  let next = postToTreasury(world, {
    ...meta,
    delta: -ev.spent,
    kind: "cost",
    reason: ev.outcome === "funded" ? `Splněno: ${ev.applied.label}` : `Nouzové řešení: ${ev.applied.label}`,
  });
  next = postToTreasury(next, {
    ...meta,
    delta: ev.applied.effects.treasuryDelta,
    kind: "effect",
    reason: `Efekt rozhodnutí: ${ev.applied.label}`,
  });
  next = setFlags(next, ev.applied.effects.setFlags, at);

  const byDecision = unlockMilestones(next, ev.applied.effects.unlockMilestoneIds, `decision:${round.id}`, at);
  const byThreshold = updateMilestones(byDecision.world, at);
  next = structuredClone(byThreshold.world);

  const winner = round.options.find((o) => o.id === ev.winnerOptionId)!;
  next.decisionHistory.push({
    episode: round.forEpisode,
    roundId: round.id,
    question: round.question,
    winningOptionId: winner.id,
    winningLabel: winner.label,
    method: ev.method,
    outcome: ev.outcome,
    appliedLabel: ev.applied.label,
    cost: ev.cost,
    spent: ev.spent,
    totalWeight: ev.totalWeight,
    decidedAt: at,
  });
  if (next.activeRoundId === round.id) next.activeRoundId = null;
  next.updatedAt = at;
  return { world: next, reached: [...byDecision.reached, ...byThreshold.reached] };
}

/** Uzavře díl: posune čítač epizod a zapíše shrnutí do kroniky pro kontinuitu dalších dílů. */
export function completeEpisode(
  world: WorldState,
  episode: { episodeNumber: number; title: string; summary: string; flags: Record<string, FlagValue>; format?: "full_episode" | "daily_short" },
  at: string,
): WorldState {
  const next = setFlags(structuredClone(world), episode.flags, at);
  next.currentEpisode = Math.max(next.currentEpisode, episode.episodeNumber);
  next.storyLog.push({ episode: episode.episodeNumber, title: episode.title, summary: episode.summary, ...(episode.format ? { format: episode.format } : {}) });
  next.updatedAt = at;
  return next;
}

/** Nejbližší nedosažený prahový milník (pro UI a prompt). */
export function nextMilestone(world: WorldState): Milestone | null {
  return (
    world.milestones
      .filter((m) => !m.reached && m.threshold !== null)
      .sort((a, b) => a.threshold! - b.threshold!)[0] ?? null
  );
}
