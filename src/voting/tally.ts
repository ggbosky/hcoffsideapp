import type { OptionId, ResolutionMethod, TallyEntry, VotingRound } from "../domain";
import { seededPick } from "../shared/random";

/** Sečte hlasy a váhy pro každou možnost (pořadí dle možností v kole). */
export function tallyVotes(round: VotingRound): TallyEntry[] {
  return round.options.map((option) => {
    const votes = round.votes.filter((v) => v.optionId === option.id);
    // Souhrnné hlasy z externích zdrojů (ankety na sítích, vlastní web) – krok 6.
    let extVotes = 0;
    let extWeight = 0;
    for (const s of round.external ?? []) {
      const n = s.votes[option.id] ?? 0;
      extVotes += n;
      extWeight += Math.round(n * s.voteWeight);
    }
    return { optionId: option.id, votes: votes.length + extVotes, weight: votes.reduce((sum, v) => sum + v.weight, 0) + extWeight };
  });
}

export interface WinnerDecision {
  winnerOptionId: OptionId;
  method: ResolutionMethod;
  tally: TallyEntry[];
  totalVotes: number;
  totalWeight: number;
  note: string;
}

/**
 * Určí vítěze kola (čistá funkce):
 *  1. součet vah < kvórum → výchozí možnost (`quorum_default`),
 *  2. jinak nejvyšší váha (`majority`),
 *  3. remíza → `default` (výchozí možnost, je-li mezi remizujícími, jinak los)
 *     nebo `seeded-random` (deterministický los podle ID kola).
 */
export function determineWinner(round: VotingRound): WinnerDecision {
  const tally = tallyVotes(round);
  const totalWeight = tally.reduce((s, t) => s + t.weight, 0);
  const totalVotes = tally.reduce((s, t) => s + t.votes, 0);
  const base = { tally, totalVotes, totalWeight };
  const defaultId = round.rules.defaultOptionId;

  if (totalWeight < round.rules.quorumWeight) {
    return {
      ...base,
      winnerOptionId: defaultId,
      method: "quorum_default",
      note: `Nedosaženo kvóra (${totalWeight}/${round.rules.quorumWeight}) – platí výchozí možnost ${defaultId}.`,
    };
  }

  const maxWeight = Math.max(...tally.map((t) => t.weight));
  const leaders = tally.filter((t) => t.weight === maxWeight).map((t) => t.optionId);
  if (leaders.length === 1) {
    return { ...base, winnerOptionId: leaders[0]!, method: "majority", note: `Většinou vyhrává ${leaders[0]} (${maxWeight} b.).` };
  }

  const winner = round.rules.tieBreak === "default" && leaders.includes(defaultId) ? defaultId : seededPick(leaders, round.id);
  return {
    ...base,
    winnerOptionId: winner,
    method: "tie_break",
    note: `Remíza ${leaders.join(" = ")} (${maxWeight} b.) – rozhodnuto pravidlem "${round.rules.tieBreak}": ${winner}.`,
  };
}

/** Body nasbírané v kole celkem a podle typu interakce. */
export function sumContributions(round: VotingRound): { roundPoints: number; pointsByType: Record<string, number> } {
  const pointsByType: Record<string, number> = {};
  for (const c of round.contributions) pointsByType[c.type] = (pointsByType[c.type] ?? 0) + c.points;
  const roundPoints = Object.values(pointsByType).reduce((a, b) => a + b, 0);
  return { roundPoints, pointsByType };
}
