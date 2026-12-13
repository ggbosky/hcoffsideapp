import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SessionIdSchema, UserIdSchema, type Contribution, type Milestone, type Voter, type VotingRound } from "../domain";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { updateMilestones } from "../world-state";
import type { EconomyConfig } from "./config";
import { postToTreasury } from "./treasury";

export const InteractionInputSchema = z.object({
  userId: UserIdSchema,
  type: z.string().regex(/^[a-z_]+$/),
  sessionId: SessionIdSchema.optional(),
  requestId: z.string().trim().min(1).max(128).optional(),
  note: z.string().trim().max(500).optional(),
  displayName: z.string().trim().max(64).optional(),
});
export type InteractionInput = z.input<typeof InteractionInputSchema>;

/** Najde fanouška, nebo založí nového se startovním kontem bodů. */
export function ensureVoter(voters: Voter[], userId: string, displayName: string | undefined, economy: EconomyConfig, at: string): Voter {
  let voter = voters.find((v) => v.id === userId);
  if (!voter) {
    voter = {
      id: userId,
      displayName: displayName || userId,
      points: economy.wallet.startingPoints,
      votesCast: 0,
      joinedAt: at,
      followedAt: null,
    };
    voters.push(voter);
  }
  return voter;
}

/** Kolikrát už uživatel daný typ interakce v kole provedl. */
export const countInRound = (round: VotingRound, userId: string, type: string) =>
  round.contributions.filter((c) => c.userId === userId && c.type === type).length;

/**
 * Ověří limity interakce dle konfigurace (čistá funkce, vyhazuje AppError).
 * `lifetime` limity se zatím uplatňují jen pro "follow" (evidence v kontě fanouška).
 */
export function assertInteractionAllowed(economy: EconomyConfig, round: VotingRound, voter: Voter, type: string): void {
  const rule = economy.interactions[type];
  if (!rule) throw new AppError(`Neznámý typ interakce „${type}“.`, 400, "unknown_interaction");
  if (type === "vote") throw new AppError("Hlas se odevzdává přes hlasování, ne jako interakce.", 400, "use_vote_endpoint");
  if (rule.limit.scope === "lifetime" && type === "follow" && voter.followedAt) {
    throw conflict(`„${voter.displayName}“ už klub sleduje.`, "duplicate_interaction");
  }
  if (rule.limit.scope === "round" && countInRound(round, voter.id, type) >= rule.limit.max) {
    throw conflict(`Limit pro „${rule.label}“ v tomto kole je ${rule.limit.max}×.`, "duplicate_interaction");
  }
}

export function makeContribution(
  c: Omit<Contribution, "id" | "sessionId" | "requestId" | "note"> & Partial<Pick<Contribution, "sessionId" | "requestId" | "note">>,
): Contribution {
  return { id: randomUUID(), sessionId: null, requestId: null, note: null, ...c };
}

export function assertRoundOpen(round: VotingRound | null, roundId: string, at: string): asserts round is VotingRound {
  if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
  if (round.status !== "open") throw conflict("Kolo už je uzavřené.", "round_closed");
  if (at > round.closesAt) throw conflict("Čas na hlasování vypršel – kolo čeká na uzavření.", "round_expired");
}

export interface InteractionResult {
  contribution: Contribution;
  /** true = stejný requestId už byl zpracován, nic se znovu nepřičetlo. */
  duplicate: boolean;
  treasuryBalance: number;
  reachedMilestones: Milestone[];
}

/** Zaznamená interakci (like, komentář, sdílení, sledování…) a připíše body do kasy. */
export async function recordInteraction(ctx: ServiceContext, roundId: string, raw: InteractionInput): Promise<InteractionResult> {
  const input = InteractionInputSchema.parse(raw);
  const at = nowIso(ctx);
  const round = await ctx.repo.getRound(roundId);
  assertRoundOpen(round, roundId, at);

  let world = await ctx.repo.getWorld();
  if (input.requestId) {
    const existing = round.contributions.find((c) => c.requestId === input.requestId && c.userId === input.userId);
    if (existing) return { contribution: existing, duplicate: true, treasuryBalance: world.treasury.balance, reachedMilestones: [] };
  }

  const economy = ctx.config.economy;
  const voters = await ctx.repo.getVoters();
  const voter = ensureVoter(voters, input.userId, input.displayName, economy, at);
  assertInteractionAllowed(economy, round, voter, input.type);
  if (input.type === "follow") voter.followedAt = at;

  const rule = economy.interactions[input.type]!;
  const contribution = makeContribution({
    type: input.type,
    userId: voter.id,
    sessionId: input.sessionId ?? null,
    requestId: input.requestId ?? null,
    note: input.note ?? null,
    points: rule.points,
    at,
  });

  world = postToTreasury(world, {
    delta: rule.points,
    kind: "contribution",
    reason: `${rule.label} (${voter.displayName})`,
    at,
    episode: round.forEpisode,
    refId: round.id,
  });
  const { world: updated, reached } = updateMilestones(world, at);

  await ctx.repo.commit({
    world: updated,
    voters,
    rounds: [{ ...round, contributions: [...round.contributions, contribution] }],
  });
  return { contribution, duplicate: false, treasuryBalance: updated.treasury.balance, reachedMilestones: reached };
}
