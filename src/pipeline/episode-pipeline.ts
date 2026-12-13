import type { EpisodeScript, VotingRound } from "../domain";
import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { generateEpisodeScript, type ScriptGenerator } from "../script-generator";
import { closeRound, openRound } from "../voting";
import { completeEpisode } from "../world-state";

export interface EpisodePipelineDeps {
  generator: ScriptGenerator;
  /** Záložní generátor při selhání hlavního; null = chyba se propaguje. */
  fallback: ScriptGenerator | null;
}

export interface GenerateEpisodeResult {
  episode: EpisodeScript;
  /** Kolo, ze kterého díl vznikl. */
  sourceRound: VotingRound;
  /** Nově otevřené kolo z cliffhangeru dílu. */
  nextRound: VotingRound;
}

/**
 * Hlavní smyčka seriálu:
 *   (uzavři kolo, je-li otevřené) → vygeneruj scénář → zapiš díl do světa → otevři další hlasování.
 */
export async function generateNextEpisode(
  ctx: ServiceContext,
  deps: EpisodePipelineDeps,
  opts: { roundId?: string } = {},
): Promise<GenerateEpisodeResult> {
  let round = await findSourceRound(ctx, opts.roundId);
  if (round.status === "consumed") throw conflict(`Z kola ${round.id} už díl vznikl (${round.episodeId}).`, "round_consumed");
  if (round.status === "open") round = (await closeRound(ctx, round.id)).round;

  const world = await ctx.repo.getWorld();
  const characters = await ctx.repo.getCharacters();
  const episodeNumber = world.currentEpisode + 1;
  const at = nowIso(ctx);

  const episode = await generateEpisodeScript(
    { episodeNumber, world, characters, round },
    { generator: deps.generator, fallback: deps.fallback, now: at },
  );

  await ctx.repo.saveWorld(
    completeEpisode(world, { episodeNumber, title: episode.title, summary: episode.synopsis, flags: episode.worldFlags }, at),
  );
  const sourceRound: VotingRound = { ...round, status: "consumed", episodeId: episode.id };
  await ctx.repo.saveRound(sourceRound);

  const nextRound = await openRound(ctx, {
    question: episode.nextVote.question,
    context: episode.nextVote.context,
    options: episode.nextVote.options,
    forEpisode: episodeNumber + 1,
  });
  episode.nextRoundId = nextRound.id;
  await ctx.repo.saveEpisode(episode);

  return { episode, sourceRound, nextRound };
}

/** Explicitní kolo, jinak aktivní kolo, jinak poslední uzavřené a ještě nevyužité. */
async function findSourceRound(ctx: ServiceContext, roundId?: string): Promise<VotingRound> {
  if (roundId) {
    const round = await ctx.repo.getRound(roundId);
    if (!round) throw notFound(`Hlasovací kolo ${roundId}`);
    return round;
  }
  const world = await ctx.repo.getWorld();
  if (world.activeRoundId) {
    const active = await ctx.repo.getRound(world.activeRoundId);
    if (active) return active;
  }
  const pending = (await ctx.repo.listRounds()).filter((r) => r.status === "closed").at(-1);
  if (!pending) throw conflict("Není žádné hlasovací kolo, ze kterého by šlo vytvořit díl.", "no_round");
  return pending;
}
