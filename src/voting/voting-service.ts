import { z } from "zod";
import {
  OptionIdSchema,
  RoundRulesSchema,
  VoteOptionSchema,
  VotingRoundSchema,
  type Milestone,
  type RoundRules,
  type Vote,
  type Voter,
  type VotingRound,
} from "../domain";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { applyDecision, applyTreasuryDelta, updateMilestones } from "../world-state";
import { resolveRound } from "./tally";

export const DEFAULT_RULES: RoundRules = {
  quorumWeight: 3,
  tieBreak: "fallback",
  fallbackOptionId: "A",
  maxBoostPerVote: 5,
};

// ── Hlasování ────────────────────────────────────────────────────────────────

export const CastVoteInputSchema = z.object({
  voterId: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[\p{L}\p{N}_.-]+$/u, "voterId smí obsahovat písmena, číslice, _ . -"),
  optionId: OptionIdSchema,
  boost: z.coerce.number().int().min(0).default(0),
  displayName: z.string().trim().max(64).optional(),
});
export type CastVoteInput = z.input<typeof CastVoteInputSchema>;

export interface CastVoteResult {
  round: VotingRound;
  vote: Vote;
  voter: Voter;
  reachedMilestones: Milestone[];
}

/**
 * Odevzdá hlas. Každý hlasující má v kole jeden hlas zdarma (váha 1) a může ho
 * posílit body ze svého konta (boost). Použité body tečou do klubové kasy.
 */
export async function castVote(ctx: ServiceContext, roundId: string, rawInput: CastVoteInput): Promise<CastVoteResult> {
  const input = CastVoteInputSchema.parse(rawInput);
  const at = nowIso(ctx);
  const round = await ctx.repo.getRound(roundId);
  if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
  if (round.status !== "open") throw conflict("Kolo už je uzavřené.", "round_closed");
  if (round.closesAt && at > round.closesAt) throw conflict("Čas na hlasování vypršel.", "round_expired");
  if (!round.options.some((o) => o.id === input.optionId)) {
    throw new AppError(`Možnost ${input.optionId} v tomto kole neexistuje.`, 400, "invalid_option");
  }
  if (round.votes.some((v) => v.voterId === input.voterId)) {
    throw conflict(`Hlas od „${input.voterId}“ už v tomto kole byl odevzdán.`, "already_voted");
  }
  if (input.boost > round.rules.maxBoostPerVote) {
    throw new AppError(`Maximální posílení hlasu je ${round.rules.maxBoostPerVote} b.`, 400, "boost_too_high");
  }

  const voters = await ctx.repo.getVoters();
  let voter = voters.find((v) => v.id === input.voterId);
  if (!voter) {
    voter = {
      id: input.voterId,
      displayName: input.displayName || input.voterId,
      points: ctx.config.economy.startingPoints,
      votesCast: 0,
      joinedAt: at,
    };
    voters.push(voter);
  }
  if (input.boost > voter.points) {
    throw new AppError(`Nedostatek bodů: máš ${voter.points}, chceš vložit ${input.boost}.`, 400, "insufficient_points");
  }

  voter.points -= input.boost;
  voter.votesCast += 1;
  const vote: Vote = { voterId: voter.id, optionId: input.optionId, boost: input.boost, weight: 1 + input.boost, castAt: at };
  const nextRound: VotingRound = { ...round, votes: [...round.votes, vote] };

  let reachedMilestones: Milestone[] = [];
  if (input.boost > 0 && ctx.config.economy.boostToTreasuryRate > 0) {
    let world = await ctx.repo.getWorld();
    world = applyTreasuryDelta(world, input.boost * ctx.config.economy.boostToTreasuryRate, `Posílený hlas (${voter.id})`, {
      at,
      episode: round.forEpisode,
      refId: round.id,
    });
    ({ world, reached: reachedMilestones } = updateMilestones(world, at));
    await ctx.repo.saveWorld(world);
  }

  await ctx.repo.saveRound(nextRound);
  await ctx.repo.saveVoters(voters);
  return { round: nextRound, vote, voter, reachedMilestones };
}

// ── Uzavření kola ────────────────────────────────────────────────────────────

export interface CloseRoundResult {
  round: VotingRound;
  reachedMilestones: Milestone[];
}

/**
 * Vyhodnotí kolo, rozdá odměny hlasujícím (účast + bonus za vítěznou stranu)
 * a promítne efekty vítězné možnosti do stavu světa.
 */
export async function closeRound(ctx: ServiceContext, roundId: string): Promise<CloseRoundResult> {
  const at = nowIso(ctx);
  const round = await ctx.repo.getRound(roundId);
  if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
  if (round.status !== "open") throw conflict("Kolo už je uzavřené.", "round_closed");

  const result = resolveRound(round, at);
  const closed: VotingRound = { ...round, status: "closed", result };

  const { participationReward, winBonus } = ctx.config.economy;
  const voters = await ctx.repo.getVoters();
  for (const vote of round.votes) {
    const voter = voters.find((v) => v.id === vote.voterId);
    if (!voter) continue;
    voter.points += participationReward + (vote.optionId === result.winnerOptionId ? winBonus : 0);
  }

  let world = applyDecision(await ctx.repo.getWorld(), closed, at);
  let reachedMilestones: Milestone[];
  ({ world, reached: reachedMilestones } = updateMilestones(world, at));

  await ctx.repo.saveRound(closed);
  await ctx.repo.saveVoters(voters);
  await ctx.repo.saveWorld(world);
  return { round: closed, reachedMilestones };
}

// ── Otevření kola ────────────────────────────────────────────────────────────

export const OpenRoundInputSchema = z.object({
  question: z.string().trim().min(3),
  context: z.string().trim().default(""),
  options: z
    .array(
      VoteOptionSchema.extend({
        effects: VoteOptionSchema.shape.effects.partial().default({}),
      }),
    )
    .min(2)
    .max(4),
  forEpisode: z.number().int().min(1).optional(),
  rules: RoundRulesSchema.partial().optional(),
  closesAt: z.string().datetime().nullable().optional(),
});
export type OpenRoundInput = z.input<typeof OpenRoundInputSchema>;

/** Otevře nové hlasovací kolo (jen pokud žádné jiné není otevřené). */
export async function openRound(ctx: ServiceContext, rawInput: OpenRoundInput): Promise<VotingRound> {
  const input = OpenRoundInputSchema.parse(rawInput);
  const at = nowIso(ctx);
  const world = await ctx.repo.getWorld();
  if (world.activeRoundId) {
    const active = await ctx.repo.getRound(world.activeRoundId);
    if (active?.status === "open") throw conflict(`Už běží kolo ${active.id}. Nejdřív ho uzavři.`, "round_already_open");
  }

  const forEpisode = input.forEpisode ?? world.currentEpisode + 1;
  const round = VotingRoundSchema.parse({
    id: `round-ep${String(forEpisode).padStart(3, "0")}-${ctx.clock().getTime().toString(36)}`,
    forEpisode,
    question: input.question,
    context: input.context,
    options: input.options.map((o) => ({
      ...o,
      effects: { treasuryDelta: o.effects.treasuryDelta ?? 0, setFlags: o.effects.setFlags ?? {} },
    })),
    votes: [],
    rules: { ...DEFAULT_RULES, ...input.rules },
    status: "open",
    result: null,
    openedAt: at,
    closesAt: input.closesAt ?? null,
    episodeId: null,
  });

  await ctx.repo.saveRound(round);
  await ctx.repo.saveWorld({ ...world, activeRoundId: round.id, updatedAt: at });
  return round;
}
