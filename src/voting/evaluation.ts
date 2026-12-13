import type { RoundEvaluation, VotingRound, WorldState } from "../domain";
import { determineWinner, sumContributions } from "./tally";

/**
 * Evaluation Engine (čistá funkce – nic neukládá, dá se použít i pro „náhled“ výsledku).
 *
 *  a) sečte hlasy a body nasbírané v kole,
 *  b) určí vítěznou možnost,
 *  c) porovná cenu vítězné volby se zůstatkem kasy:
 *     - stačí → `funded`: zaplatí se plná cena a použije se pozitivní efekt,
 *     - nestačí → `fallback`: použije se nouzové řešení možnosti; jeho cena se zaplatí
 *       nejvýš do výše zůstatku (kasa nejde do mínusu kvůli improvizaci).
 */
export function evaluateRound(round: VotingRound, world: WorldState, decidedAt: string): RoundEvaluation {
  const decision = determineWinner(round);
  const winner = round.options.find((o) => o.id === decision.winnerOptionId);
  if (!winner) throw new Error(`Vítězná možnost ${decision.winnerOptionId} v kole ${round.id} neexistuje`);
  const { roundPoints, pointsByType } = sumContributions(round);

  const balanceBefore = world.treasury.balance;
  const funded = balanceBefore >= winner.cost;
  const shortfall = funded ? 0 : Math.round((winner.cost - balanceBefore) * 100) / 100;
  const applied = funded
    ? { label: winner.label, description: winner.description, effects: winner.effects }
    : { label: winner.fallback.label, description: winner.fallback.description, effects: winner.fallback.effects };
  const spent = funded ? winner.cost : Math.min(winner.fallback.cost, Math.max(0, balanceBefore));
  const balanceAfter = Math.round((balanceBefore - spent + applied.effects.treasuryDelta) * 100) / 100;
  const cur = world.treasury.currency;

  const budgetNote = funded
    ? `Kasa (${balanceBefore} ${cur}) pokryla cenu ${winner.cost} ${cur} → „${winner.label}“ se splní.`
    : `V kase chybí ${shortfall} ${cur} (má ${balanceBefore}, cena ${winner.cost}) → nouzové řešení „${winner.fallback.label}“.`;

  return {
    roundId: round.id,
    winnerOptionId: winner.id,
    method: decision.method,
    tally: decision.tally,
    totalVotes: decision.totalVotes,
    totalWeight: decision.totalWeight,
    roundPoints,
    pointsByType,
    outcome: funded ? "funded" : "fallback",
    cost: winner.cost,
    balanceBefore,
    shortfall,
    spent,
    balanceAfter,
    applied,
    unlockedMilestoneIds: applied.effects.unlockMilestoneIds.filter((id) =>
      world.milestones.some((m) => m.id === id && !m.reached),
    ),
    note: `${decision.note} ${budgetNote}`,
    decidedAt,
  };
}
