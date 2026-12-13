import type { RoundResult, TallyEntry, VotingRound } from "../domain";
import { seededPick } from "../shared/random";

/** Sečte hlasy a váhy pro každou možnost (pořadí dle možností v kole). */
export function tallyVotes(round: VotingRound): TallyEntry[] {
  return round.options.map((option) => {
    const votes = round.votes.filter((v) => v.optionId === option.id);
    return {
      optionId: option.id,
      votes: votes.length,
      weight: votes.reduce((sum, v) => sum + v.weight, 0),
    };
  });
}

/**
 * Vyhodnotí kolo (čistá funkce):
 *  1. Pokud součet vah nedosáhne kvóra → nouzové řešení (fallbackOptionId).
 *  2. Jinak vyhrává možnost s nejvyšší vahou.
 *  3. Remíza → dle rules.tieBreak:
 *     - "fallback": nouzová možnost, pokud je mezi remizujícími; jinak deterministický los,
 *     - "seeded-random": deterministický los podle ID kola (reprodukovatelný).
 */
export function resolveRound(round: VotingRound, decidedAt: string): RoundResult {
  const tally = tallyVotes(round);
  const totalWeight = tally.reduce((s, t) => s + t.weight, 0);
  const totalVotes = tally.reduce((s, t) => s + t.votes, 0);
  const base = { tally, totalVotes, totalWeight, decidedAt };
  const fallbackId = round.rules.fallbackOptionId;

  if (totalWeight < round.rules.quorumWeight) {
    return {
      ...base,
      winnerOptionId: fallbackId,
      method: "fallback_quorum",
      note: `Nedosaženo kvóra (${totalWeight}/${round.rules.quorumWeight}) – použito nouzové řešení ${fallbackId}.`,
    };
  }

  const maxWeight = Math.max(...tally.map((t) => t.weight));
  const leaders = tally.filter((t) => t.weight === maxWeight).map((t) => t.optionId);

  if (leaders.length === 1) {
    const winner = leaders[0]!;
    return { ...base, winnerOptionId: winner, method: "majority", note: `Většinou vyhrává ${winner} (${maxWeight} b.).` };
  }

  const winner =
    round.rules.tieBreak === "fallback" && leaders.includes(fallbackId)
      ? fallbackId
      : seededPick(leaders, round.id);
  return {
    ...base,
    winnerOptionId: winner,
    method: "tie_break",
    note: `Remíza ${leaders.join(" = ")} (${maxWeight} b.) – rozhodnuto pravidlem "${round.rules.tieBreak}": ${winner}.`,
  };
}
