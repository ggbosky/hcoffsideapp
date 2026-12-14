import type { EpisodeScript } from "../domain";
import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { generateEpisodeScript, type ScriptGenerator } from "../script-generator";
import { closeVotingRound, type CloseVotingRoundResult } from "../voting";
import { prepareScriptPacing } from "./pacing-pipeline";

/** Výsledek uzavření kola v pipeline – na rozdíl od closeVotingRound vždy s novým dílem. */
export type EpisodeCloseResult = CloseVotingRoundResult & { episode: EpisodeScript };

export interface EpisodePipelineDeps {
  generator: ScriptGenerator;
  /** Záložní generátor při selhání hlavního; null = chyba se propaguje (a nic se neuloží). */
  fallback: ScriptGenerator | null;
  /** Poznámka k režimu generování (rozhodnutí rozpočtu) – uloží se do generatedBy.note. */
  note?: string | null;
}

/**
 * Hlavní smyčka seriálu – „Uzavřít kolo a vygenerovat další díl“:
 *   closeVotingRound() → výsledek (RoundEvaluation) → script-generator → díl + cliffhanger
 *   → automaticky založené navazující kolo. Vše v jedné atomické transakci.
 */
export async function closeRoundAndGenerateEpisode(
  ctx: ServiceContext,
  deps: EpisodePipelineDeps,
  opts: { roundId?: string } = {},
): Promise<EpisodeCloseResult> {
  const roundId = opts.roundId ?? (await activeRoundId(ctx));
  const result = await closeVotingRound(ctx, roundId, {
    planNext: async ({ evaluation, round, world, characters, episodeNumber }) => {
      const generated = await generateEpisodeScript(
        { episodeNumber, world, characters, round, evaluation },
        { generator: deps.generator, fallback: deps.fallback, now: nowIso(ctx), note: deps.note ?? null },
      );
      // Krok 6: dlouhé repliky/záběry se rozdělí hned ve scénáři a díl dostane souhrn kontroly tempa.
      const episode = prepareScriptPacing(ctx, generated, characters, world);
      return {
        episode,
        proposal: { question: episode.nextVote.question, context: episode.nextVote.context, options: episode.nextVote.options },
      };
    },
  });
  // planNext vždy vrací díl, takže tu episode nikdy není null.
  return result as EpisodeCloseResult;
}

/**
 * Automatické uzavření: pokud aktivnímu kolu vypršel čas, uzavře ho a vygeneruje díl.
 * Vrací null, když není co uzavírat.
 */
export async function closeExpiredRound(ctx: ServiceContext, deps: EpisodePipelineDeps): Promise<EpisodeCloseResult | null> {
  const world = await ctx.repo.getWorld();
  if (!world.activeRoundId) return null;
  const round = await ctx.repo.getRound(world.activeRoundId);
  if (!round || round.status !== "open" || nowIso(ctx) < round.closesAt) return null;
  return closeRoundAndGenerateEpisode(ctx, deps, { roundId: round.id });
}

async function activeRoundId(ctx: ServiceContext): Promise<string> {
  const world = await ctx.repo.getWorld();
  if (!world.activeRoundId) throw conflict("Není otevřené žádné hlasovací kolo.", "no_round");
  const round = await ctx.repo.getRound(world.activeRoundId);
  if (!round) throw notFound(`Hlasovací kolo ${world.activeRoundId}`);
  return round.id;
}
