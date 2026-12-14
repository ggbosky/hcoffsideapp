import { conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { generateEpisodeScript, type ScriptGenerator } from "../script-generator";
import { closeVotingRound, type CloseVotingRoundResult } from "../voting";
import { buildCommunityBriefs, eventsForEpisode, markEventsUsed, refreshCommunity } from "../community-events";
import { episodeFormat, type CommunityState, type EpisodeFormat, type EpisodeScript, type LibraryUsage, type RecapItem, type WorldState } from "../domain";
import { assertFormatEnabled, defaultFormatFor, lengthRangeFor, type FormatsConfig } from "../production-config";
import { LIBRARY_SECTIONS, pickFromLibrary, recordLibraryUsage, type StoryLibrary } from "../story-library";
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
  opts: { roundId?: string; format?: EpisodeFormat } = {},
): Promise<EpisodeCloseResult> {
  if (opts.format) assertFormatEnabled(ctx.config.production, opts.format);
  const roundId = opts.roundId ?? (await activeRoundId(ctx));
  const episodes = await ctx.repo.listEpisodes();
  const result = await closeVotingRound(ctx, roundId, {
    planNext: async ({ evaluation, round, world: applied, characters, episodeNumber }) => {
      const now = nowIso(ctx);
      const { config } = ctx;
      // Krok 8: komunita – uzavřít prošlá hlasování o detailech, vyhodnotit výzvy a milníky (po výsledku kola),
      // vybrat schválené události pro tento díl a čerstvé nápady z katalogu.
      const rounds = await ctx.repo.listRounds();
      const refreshed = refreshCommunity(applied.community, { world: applied, rounds: rounds.map((r) => (r.id === round.id ? round : r)), now }).state;
      const world: WorldState = { ...applied, community: refreshed };
      // Krok 9: formát dílu – zvolený při uzavření, jinak podle nastavení (pevný / střídání).
      const format = opts.format ?? defaultFormatFor(config.production, episodeNumber);
      const fset = config.production.formats[format];
      const range = lengthRangeFor(config.production, world, format);
      const recap = format === "full_episode" && fset.recap.enabled ? recapSince(episodes, fset.recap.maxItems) : [];
      const events = eventsForEpisode(refreshed, episodeNumber, fset.maxCommunityEvents ?? config.community.events.maxPerEpisode);
      const lib = config.community.library;
      const inspiration = pickFromLibrary(config.storyLibrary, {
        world,
        characters,
        episodeNumber,
        cooldownEpisodes: lib.cooldownEpisodes,
        tagCooldownEpisodes: lib.tagCooldownEpisodes,
        offer: lib.offer,
        seed: round.id,
      });
      const community = buildCommunityBriefs(events, { world, characters });
      const generated = await generateEpisodeScript(
        { episodeNumber, world, characters, round, evaluation, community, inspiration, format: { kind: format, ...range, maxScenes: fset.maxScenes }, recap },
        { generator: deps.generator, fallback: deps.fallback, now, note: deps.note ?? null },
      );
      // Krok 6: dlouhé repliky/záběry se rozdělí hned ve scénáři a díl dostane souhrn kontroly tempa.
      const episode = prepareScriptPacing(ctx, generated, characters, world);
      const how = episode.generatedBy.mode === "template" ? "used" : "offered";
      const usage: LibraryUsage[] = (episode.community?.libraryIds ?? []).map((itemId) => ({
        itemId,
        kind: libraryKindOf(config.storyLibrary, itemId),
        episode: episodeNumber,
        how,
        at: now,
      }));
      const nextCommunity: CommunityState = recordLibraryUsage(markEventsUsed(refreshed, events.map((e) => e.id), episodeNumber, now), usage);
      return {
        episode,
        proposal: {
          question: episode.nextVote.question,
          context: episode.nextVote.context,
          options: episode.nextVote.options,
          // Krátký díl = krátké hlasování (denní rytmus); hlavní díl = výchozí délka kola.
          ...(fset.roundHours ? { durationHours: fset.roundHours } : {}),
        },
        updateWorld: (w) => ({ ...w, community: nextCommunity }),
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
export async function closeExpiredRound(ctx: ServiceContext, deps: EpisodePipelineDeps, opts: { format?: EpisodeFormat } = {}): Promise<EpisodeCloseResult | null> {
  const world = await ctx.repo.getWorld();
  if (!world.activeRoundId) return null;
  const round = await ctx.repo.getRound(world.activeRoundId);
  if (!round || round.status !== "open" || nowIso(ctx) < round.closesAt) return null;
  return closeRoundAndGenerateEpisode(ctx, deps, { roundId: round.id, format: opts.format });
}

/**
 * Rekapitulace pro hlavní díl: krátké denní díly od posledního hlavního dílu (nejvýš `max` posledních).
 * Shrnutí = první poznámka kontinuity (co se skutečně stalo), jinak logline.
 */
export function recapSince(episodes: Pick<EpisodeScript, "episodeNumber" | "title" | "logline" | "continuityNotes" | "format">[], max: number): RecapItem[] {
  const sorted = [...episodes].sort((a, b) => a.episodeNumber - b.episodeNumber);
  const lastFull = sorted.findLastIndex((e) => episodeFormat(e) === "full_episode");
  const shorts = sorted.slice(lastFull + 1).filter((e) => episodeFormat(e) === "daily_short");
  return (max > 0 ? shorts.slice(-max) : [])
    .map((e) => ({ episode: e.episodeNumber, title: e.title, summary: e.continuityNotes[0] ?? e.logline, format: "daily_short" as const }));
}

/** Formáty pro UI/CLI (popisky a hlavní poměr stran). */
export const formatChoices = (formats: FormatsConfig) =>
  (["full_episode", "daily_short"] as const).map((id) => ({ id, enabled: formats[id].enabled, label: formats[id].label, aspect: formats[id].aspect, targetSec: formats[id].targetSec, minSec: formats[id].minSec, maxSec: formats[id].maxSec }));

async function activeRoundId(ctx: ServiceContext): Promise<string> {
  const world = await ctx.repo.getWorld();
  if (!world.activeRoundId) throw conflict("Není otevřené žádné hlasovací kolo.", "no_round");
  const round = await ctx.repo.getRound(world.activeRoundId);
  if (!round) throw notFound(`Hlasovací kolo ${world.activeRoundId}`);
  return round.id;
}

/** Druh položky katalogu podle ID (interludia šablony mají předponu „interlude:“). */
function libraryKindOf(lib: StoryLibrary, itemId: string): LibraryUsage["kind"] {
  if (itemId.startsWith("interlude:")) return "interlude";
  for (const [kind, key] of Object.entries(LIBRARY_SECTIONS) as [keyof typeof LIBRARY_SECTIONS, (typeof LIBRARY_SECTIONS)[keyof typeof LIBRARY_SECTIONS]][]) {
    if (lib[key].some((i) => i.id === itemId)) return kind;
  }
  return "scene";
}
