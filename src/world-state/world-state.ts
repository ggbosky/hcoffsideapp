import type { FlagValue, Milestone, VotingRound, WorldState } from "../domain";

/*
 * Čisté funkce nad stavem světa. Každá vrací NOVÝ objekt (vstup nemění),
 * takže se dají snadno testovat a skládat.
 */

export interface TreasuryMeta {
  at: string;
  episode: number | null;
  refId: string | null;
}

/** Připíše/odepíše částku z klubové kasy a zapíše pohyb do účetní knihy. */
export function applyTreasuryDelta(world: WorldState, delta: number, reason: string, meta: TreasuryMeta): WorldState {
  if (delta === 0) return world;
  const next = structuredClone(world);
  next.treasury.balance = Math.round((next.treasury.balance + delta) * 100) / 100;
  next.treasury.ledger.push({
    at: meta.at,
    delta,
    balanceAfter: next.treasury.balance,
    reason,
    episode: meta.episode,
    refId: meta.refId,
  });
  next.updatedAt = meta.at;
  return next;
}

/** Odemkne milníky, jejichž práh kasa dosáhla. Jednou dosažený milník zůstává dosažený. */
export function updateMilestones(world: WorldState, at: string): { world: WorldState; reached: Milestone[] } {
  const pending = world.milestones.filter((m) => !m.reached && world.treasury.balance >= m.threshold);
  if (pending.length === 0) return { world, reached: [] };
  const next = structuredClone(world);
  const reached: Milestone[] = [];
  for (const m of next.milestones) {
    if (!m.reached && next.treasury.balance >= m.threshold) {
      m.reached = true;
      m.reachedAtEpisode = next.currentEpisode;
      if (m.unlockFlag) next.flags[m.unlockFlag] = true;
      reached.push(m);
    }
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
 * Promítne vyhodnocené hlasovací kolo do světa: efekty vítězné možnosti (kasa, příznaky)
 * a záznam do historie rozhodnutí. Kolo musí mít výsledek.
 */
export function applyDecision(world: WorldState, round: VotingRound, at: string): WorldState {
  if (!round.result) throw new Error(`Kolo ${round.id} nemá výsledek`);
  const winner = round.options.find((o) => o.id === round.result!.winnerOptionId);
  if (!winner) throw new Error(`Vítězná možnost ${round.result.winnerOptionId} v kole ${round.id} neexistuje`);

  let next = applyTreasuryDelta(world, winner.effects.treasuryDelta, `Rozhodnutí komunity: ${winner.label}`, {
    at,
    episode: round.forEpisode,
    refId: round.id,
  });
  next = setFlags(next, winner.effects.setFlags, at);
  next = structuredClone(next);
  next.decisionHistory.push({
    episode: round.forEpisode,
    roundId: round.id,
    question: round.question,
    winningOptionId: winner.id,
    winningLabel: winner.label,
    method: round.result.method,
    totalWeight: round.result.totalWeight,
    decidedAt: at,
  });
  if (next.activeRoundId === round.id) next.activeRoundId = null;
  next.updatedAt = at;
  return next;
}

/** Uzavře díl: posune čítač epizod a zapíše shrnutí do kroniky pro kontinuitu dalších dílů. */
export function completeEpisode(
  world: WorldState,
  episode: { episodeNumber: number; title: string; summary: string; flags: Record<string, FlagValue> },
  at: string,
): WorldState {
  const next = setFlags(structuredClone(world), episode.flags, at);
  next.currentEpisode = Math.max(next.currentEpisode, episode.episodeNumber);
  next.storyLog.push({ episode: episode.episodeNumber, title: episode.title, summary: episode.summary });
  next.updatedAt = at;
  return next;
}

/** Nejbližší nedosažený milník (pro UI a prompt). */
export function nextMilestone(world: WorldState): Milestone | null {
  return (
    [...world.milestones].filter((m) => !m.reached).sort((a, b) => a.threshold - b.threshold)[0] ?? null
  );
}
