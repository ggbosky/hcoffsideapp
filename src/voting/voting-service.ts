import { z } from "zod";
import {
  OptionEffectsSchema,
  OptionIdSchema,
  RoundRulesSchema,
  SessionIdSchema,
  UserIdSchema,
  VoteOptionSchema,
  VotingRoundSchema,
  type Character,
  type EpisodeScript,
  type Milestone,
  type RoundEvaluation,
  type Vote,
  type Voter,
  type VoteOption,
  type VotingRound,
  type WorldState,
} from "../domain";
import type { EconomyConfig } from "../economy/config";
import { assertRoundOpen, ensureVoter, makeContribution } from "../economy/contributions";
import { postToTreasury } from "../economy/treasury";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { applyEvaluation, completeEpisode, updateMilestones } from "../world-state";
import { evaluateRound } from "./evaluation";

// ── Hlasování ────────────────────────────────────────────────────────────────

export const CastVoteInputSchema = z.object({
  voterId: UserIdSchema,
  optionId: OptionIdSchema,
  boost: z.coerce.number().int().min(0).default(0),
  sessionId: SessionIdSchema.optional(),
  displayName: z.string().trim().max(64).optional(),
});
export type CastVoteInput = z.input<typeof CastVoteInputSchema>;

export interface CastVoteResult {
  round: VotingRound;
  vote: Vote;
  voter: Voter;
  treasuryBalance: number;
  reachedMilestones: Milestone[];
}

/**
 * Odevzdá hlas. Ochrana proti duplicitě: jeden hlas na uživatele A jeden na relaci (sessionId).
 * Hlas sám přinese do kasy body dle `interactions.vote`, posílení (boost) navíc
 * `boost × treasuryPointsPerBoost` – body se strhnou z osobního konta fanouška.
 */
export async function castVote(ctx: ServiceContext, roundId: string, raw: CastVoteInput): Promise<CastVoteResult> {
  const input = CastVoteInputSchema.parse(raw);
  const economy = ctx.config.economy;
  const at = nowIso(ctx);
  const round = await ctx.repo.getRound(roundId);
  assertRoundOpen(round, roundId, at);

  if (!round.options.some((o) => o.id === input.optionId)) {
    throw new AppError(`Možnost ${input.optionId} v tomto kole neexistuje.`, 400, "invalid_option");
  }
  if (round.votes.some((v) => v.voterId === input.voterId)) {
    throw conflict(`Hlas od „${input.voterId}“ už v tomto kole byl odevzdán.`, "already_voted");
  }
  if (input.sessionId && round.votes.some((v) => v.sessionId === input.sessionId)) {
    throw conflict("Z tohoto zařízení už v tomto kole někdo hlasoval.", "already_voted_session");
  }
  if (input.boost > round.rules.maxBoostPerVote) {
    throw new AppError(`Maximální posílení hlasu je ${round.rules.maxBoostPerVote} b.`, 400, "boost_too_high");
  }

  const voters = await ctx.repo.getVoters();
  const voter = ensureVoter(voters, input.voterId, input.displayName, economy, at);
  if (input.boost > voter.points) {
    throw new AppError(`Nedostatek bodů: na kontě je ${voter.points}, posílení ${input.boost}.`, 400, "insufficient_points");
  }
  voter.points -= input.boost;
  voter.votesCast += 1;

  const vote: Vote = {
    voterId: voter.id,
    sessionId: input.sessionId ?? null,
    optionId: input.optionId,
    boost: input.boost,
    weight: 1 + input.boost,
    castAt: at,
  };
  const base = { userId: voter.id, sessionId: input.sessionId ?? null, at };
  const contributions = [makeContribution({ ...base, type: "vote", points: economy.interactions.vote!.points })];
  if (input.boost > 0 && economy.boost.treasuryPointsPerBoost > 0) {
    contributions.push(makeContribution({ ...base, type: "boost", points: input.boost * economy.boost.treasuryPointsPerBoost }));
  }

  let world = await ctx.repo.getWorld();
  for (const c of contributions) {
    world = postToTreasury(world, {
      delta: c.points,
      kind: c.type === "boost" ? "boost" : "contribution",
      reason: `${c.type === "boost" ? "Posílený hlas" : "Hlas"} (${voter.displayName})`,
      at,
      episode: round.forEpisode,
      refId: round.id,
    });
  }
  const { world: updated, reached } = updateMilestones(world, at);
  const nextRound: VotingRound = { ...round, votes: [...round.votes, vote], contributions: [...round.contributions, ...contributions] };

  await ctx.repo.commit({ world: updated, voters, rounds: [nextRound] });
  return { round: nextRound, vote, voter, treasuryBalance: updated.treasury.balance, reachedMilestones: reached };
}

// ── Zakládání kol ────────────────────────────────────────────────────────────

const EffectsInputSchema = OptionEffectsSchema.partial().default({});
const OptionInputSchema = VoteOptionSchema.extend({
  cost: z.number().min(0).default(0),
  effects: EffectsInputSchema,
  fallback: z
    .object({
      label: z.string(),
      description: z.string().default(""),
      cost: z.number().min(0).default(0),
      effects: EffectsInputSchema,
    })
    .optional(),
});

export const NextRoundProposalSchema = z.object({
  question: z.string().trim().min(3),
  context: z.string().trim().default(""),
  options: z.array(OptionInputSchema).min(2).max(4),
  rules: RoundRulesSchema.partial().optional(),
  durationHours: z.number().positive().optional(),
});
export type NextRoundProposal = z.input<typeof NextRoundProposalSchema>;

const fullEffects = (e: z.infer<typeof EffectsInputSchema>) => ({
  treasuryDelta: e.treasuryDelta ?? 0,
  setFlags: e.setFlags ?? {},
  unlockMilestoneIds: e.unlockMilestoneIds ?? [],
});

/** Sestaví nové (otevřené) kolo z návrhu – čistá funkce. */
export function buildRound(proposal: NextRoundProposal, forEpisode: number, economy: EconomyConfig, now: Date): VotingRound {
  const p = NextRoundProposalSchema.parse(proposal);
  const options: VoteOption[] = p.options.map((o) => ({
    id: o.id,
    label: o.label,
    description: o.description,
    cost: o.cost,
    effects: fullEffects(o.effects),
    fallback: o.fallback
      ? { label: o.fallback.label, description: o.fallback.description, cost: o.fallback.cost, effects: fullEffects(o.fallback.effects) }
      : { label: `${o.label} (odloženo)`, description: "Na volbu nejsou peníze – klub ji musí odložit.", cost: 0, effects: fullEffects({}) },
  }));
  const hours = p.durationHours ?? economy.round.durationHours;
  return VotingRoundSchema.parse({
    id: `round-ep${String(forEpisode).padStart(3, "0")}-${now.getTime().toString(36)}`,
    forEpisode,
    question: p.question,
    context: p.context,
    options,
    votes: [],
    contributions: [],
    rules: {
      quorumWeight: economy.round.quorumWeight,
      tieBreak: economy.round.tieBreak,
      // Bez kvóra platí nejlevnější možnost (nejbezpečnější pro kasu).
      defaultOptionId: options.reduce((min, o) => (o.cost < min.cost ? o : min), options[0]!).id,
      maxBoostPerVote: economy.boost.maxPerVote,
      ...p.rules,
    },
    status: "open",
    result: null,
    openedAt: now.toISOString(),
    closesAt: new Date(now.getTime() + hours * 3_600_000).toISOString(),
    episodeId: null,
    nextRoundId: null,
  });
}

/** Ručně otevře kolo (jen pokud žádné jiné neběží). */
export async function openRound(ctx: ServiceContext, proposal: NextRoundProposal): Promise<VotingRound> {
  const world = await ctx.repo.getWorld();
  if (world.activeRoundId) {
    const active = await ctx.repo.getRound(world.activeRoundId);
    if (active?.status === "open") throw conflict(`Už běží kolo ${active.id}. Nejdřív ho uzavři.`, "round_already_open");
  }
  const round = buildRound(proposal, world.currentEpisode + 1, ctx.config.economy, ctx.clock());
  await ctx.repo.commit({ rounds: [round], world: { ...world, activeRoundId: round.id, updatedAt: round.openedAt } });
  return round;
}

// ── Uzavření kola ────────────────────────────────────────────────────────────

export interface PlanNextInput {
  evaluation: RoundEvaluation;
  /** Uzavřené kolo (s výsledkem). */
  round: VotingRound;
  /** Svět PO uplatnění výsledku (kasa, příznaky, milníky). */
  world: WorldState;
  characters: Character[];
  episodeNumber: number;
}

export interface NextRoundPlan {
  proposal: NextRoundProposal;
  /** Díl vzniklý z výsledku – uloží se ve stejné transakci. */
  episode?: EpisodeScript;
  /** Úprava světa ve stejné transakci (krok 8: komunitní události „použito“, evidence katalogu nápadů). */
  updateWorld?: (world: WorldState) => WorldState;
}

/** Navrhne navazující kolo – typicky zavolá generátor scénáře a vezme jeho cliffhanger. */
export type PlanNext = (input: PlanNextInput) => Promise<NextRoundPlan>;

export interface CloseVotingRoundResult {
  evaluation: RoundEvaluation;
  closedRound: VotingRound;
  nextRound: VotingRound;
  episode: EpisodeScript | null;
  reachedMilestones: Milestone[];
  world: WorldState;
}

/**
 * Uzavře hlasovací kolo:
 *  a)+b)+c) Evaluation Engine – sečte hlasy a body, určí vítěze, ověří kasu (splnění / nouzové řešení),
 *  uplatní výsledek na svět a zapíše historii; rozdá odměny fanouškům,
 *  d) přes `planNext` (generátor scénáře) získá díl a navazující kolo a automaticky ho založí.
 *
 * Vše se uloží JEDNÍM atomickým commitem – pokud cokoli selže (i generování dílu),
 * nezmění se nic a kolo zůstane otevřené.
 */
export async function closeVotingRound(ctx: ServiceContext, roundId: string, opts: { planNext: PlanNext }): Promise<CloseVotingRoundResult> {
  const at = nowIso(ctx);
  const round = await ctx.repo.getRound(roundId);
  if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
  if (round.status !== "open") throw conflict("Kolo už je uzavřené.", "round_closed");

  const [worldBefore, characters, voters] = await Promise.all([ctx.repo.getWorld(), ctx.repo.getCharacters(), ctx.repo.getVoters()]);

  // a–c) vyhodnocení a dopad na svět
  const evaluation = evaluateRound(round, worldBefore, at);
  const applied = applyEvaluation(worldBefore, round, evaluation, at);
  evaluation.unlockedMilestoneIds = applied.reached.map((m) => m.id);

  // odměny fanouškům (osobní konta, ne kasa)
  const { participationReward, winBonus } = ctx.config.economy.wallet;
  for (const vote of round.votes) {
    const voter = voters.find((v) => v.id === vote.voterId);
    if (voter) voter.points += participationReward + (vote.optionId === evaluation.winnerOptionId ? winBonus : 0);
  }

  const closedRound: VotingRound = { ...round, status: "closed", result: evaluation };
  const episodeNumber = worldBefore.currentEpisode + 1;

  // d) díl + navazující kolo
  const plan = await opts.planNext({ evaluation, round: closedRound, world: applied.world, characters, episodeNumber });
  const nextRound = buildRound(plan.proposal, episodeNumber + 1, ctx.config.economy, ctx.clock());

  let world = applied.world;
  let episode: EpisodeScript | null = null;
  if (plan.episode) {
    episode = { ...plan.episode, nextRoundId: nextRound.id };
    world = completeEpisode(world, { episodeNumber, title: episode.title, summary: episode.synopsis, flags: episode.worldFlags, format: episode.format }, at);
    closedRound.episodeId = episode.id;
  }
  closedRound.nextRoundId = nextRound.id;
  if (plan.updateWorld) world = plan.updateWorld(world);
  world = { ...world, activeRoundId: nextRound.id, updatedAt: at };

  await ctx.repo.commit({ world, voters, rounds: [closedRound, nextRound], episodes: episode ? [episode] : [] });
  return { evaluation, closedRound, nextRound, episode, reachedMilestones: applied.reached, world };
}

/** Náhled: jak by dopadlo vyhodnocení, kdyby se kolo uzavřelo teď (nic neukládá). */
export async function previewRound(ctx: ServiceContext, roundId: string): Promise<RoundEvaluation> {
  const round = await ctx.repo.getRound(roundId);
  if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
  if (round.result) return round.result;
  return evaluateRound(round, await ctx.repo.getWorld(), nowIso(ctx));
}
