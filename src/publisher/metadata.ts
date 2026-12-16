import type { Character, EpisodeScript, VotingRound, WorldState } from "../domain";
import { tallyVotes } from "../voting/tally";
import type { ChapterList } from "./chapters";
import { formatChapters } from "./chapters";
import type { EpisodeClip } from "../clips";
import type { PublishConfig } from "./config";
import { episodeTiming, truncate, ytText, ytTimestamp } from "./timeline";

/** Limity YouTube Data API (snippet): název 100 znaků, popis 5000 znaků, tagy 500 znaků celkem. */
export const YT_LIMITS = { title: 100, description: 5000, tags: 500 } as const;

export interface VoteSummary {
  question: string;
  winner: { optionId: string; label: string; sharePercent: number | null };
  options: { optionId: string; label: string; weight: number; votes: number; sharePercent: number }[];
  totalWeight: number;
  totalVotes: number;
  method: string;
  outcome: "funded" | "fallback";
  appliedLabel: string;
  cost: number;
  spent: number;
  shortfall: number;
}

export interface TreasurySummary {
  currency: string;
  /** Stav kasy hned po rozhodnutí v tomto díle (z účetní knihy). */
  balanceAfterDecision: number | null;
  totalRaised: number;
  milestonesReached: { title: string; episode: number | null }[];
  reachedThisEpisode: string[];
  next: { title: string; threshold: number; missing: number } | null;
}

export interface EpisodeMetadata {
  title: string;
  /** Další varianty názvu (A/B test, ruční výběr při schvalování). */
  titleVariants: string[];
  description: string;
  tags: string[];
  hashtags: string[];
  language: string;
  vote: VoteSummary | null;
  treasury: TreasurySummary;
  nextVote: { question: string; options: { id: string; label: string; cost: number }[] };
  social: {
    /** Krátký post (X/Threads) – max. 280 znaků. */
    short: string;
    /** Popisek pro Instagram / TikTok / YouTube Shorts. */
    caption: string;
    /** Delší příspěvek (komunita, Discord, Facebook). */
    community: string;
  };
  warnings: string[];
}

export interface MetadataInput {
  episode: EpisodeScript;
  world: WorldState;
  characters: Character[];
  /** Kolo, ze kterého díl vznikl (hlasy pro procenta); null = bez procent. */
  round: VotingRound | null;
  chapters: ChapterList;
  clips: EpisodeClip[];
  config: PublishConfig["metadata"];
}

export function buildEpisodeMetadata(input: MetadataInput): EpisodeMetadata {
  const { episode, world, config } = input;
  const warnings: string[] = [];
  const series = world.series.title;
  const cur = world.treasury.currency;
  const vote = voteSummary(input);
  const treasury = treasurySummary(input);
  const hook = vote ? (vote.outcome === "funded" ? "fanoušci rozhodli" : "kasa nestačila") : "nový díl";

  // ── název ──
  const fill = (tpl: string) =>
    ytText(tpl.replaceAll("{title}", episode.title).replaceAll("{series}", series).replaceAll("{n}", String(episode.episodeNumber)).replaceAll("{hook}", hook));
  const variants = [
    fill(config.titleTemplate),
    ytText(`${episode.title} (${series} #${episode.episodeNumber})`),
    vote ? ytText(`${capitalize(hook)}: ${episode.title} | ${series}`) : ytText(`${series}: ${episode.title}`),
    episode.hook ? ytText(`${truncate(episode.hook.replace(/[.!?…]+$/, ""), 60)} | ${series} #${episode.episodeNumber}`) : "",
  ]
    .filter(Boolean)
    .map((t) => (t.length <= YT_LIMITS.title ? t : truncate(ytText(episode.title), YT_LIMITS.title)));
  const titleVariants = [...new Set(variants)];

  // ── popis ──
  const parts: string[] = [];
  // První dva řádky vidí divák před „Zobrazit více“: háček dílu a rovnou výzva k hlasování.
  const head = [ytText(episode.hook ?? episode.logline)];
  head.push(config.voteUrl ? `Hlasuj o dalším dílu: ${config.voteUrl}` : "Hlasuj o dalším dílu: napiš svou volbu do komentářů.");
  parts.push(head.join("\n"));
  parts.push(ytText(episode.logline));
  parts.push(truncate(ytText(episode.synopsis), 700));
  if (vote) {
    const lines = [`CO ROZHODLI FANOUŠCI`, ytText(vote.question)];
    for (const o of vote.options) {
      lines.push(`${o.optionId === vote.winner.optionId ? "✔" : "•"} ${o.optionId}) ${ytText(o.label)} – ${o.sharePercent} % (${o.weight} b., ${o.votes} hl.)`);
    }
    lines.push(
      vote.outcome === "funded"
        ? vote.cost > 0
          ? `Kasa na to měla: zaplaceno ${vote.spent} ${cur}.`
          : "Rozhodnutí kasu nic nestálo."
        : `Kasa nestačila (cena ${vote.cost} ${cur}, chybělo ${vote.shortfall}) → nouzové řešení: ${ytText(vote.appliedLabel)}.`,
    );
    if (vote.method === "quorum_default") lines.push("Hlasů bylo málo (nedosaženo kvóra) – platila výchozí možnost.");
    parts.push(lines.join("\n"));
  } else {
    warnings.push("K dílu chybí záznam rozhodnutí – popis je bez shrnutí hlasování.");
  }
  const t = treasury;
  const money = [`KLUBOVÁ KASA: ${t.balanceAfterDecision ?? world.treasury.balance} ${cur} (celkem od fanoušků ${t.totalRaised} ${cur})`];
  for (const m of t.reachedThisEpisode) money.push(`V tomto díle odemčeno: ${ytText(m)}`);
  if (t.next) money.push(`Další milník: ${ytText(t.next.title)} – chybí ${t.next.missing} ${cur}`);
  parts.push(money.join("\n"));
  if (input.chapters.chapters.length) parts.push(`KAPITOLY\n${formatChapters(input.chapters)}`);
  const nextVote = {
    question: episode.nextVote.question,
    options: episode.nextVote.options.map((o) => ({ id: o.id, label: o.label, cost: o.cost })),
  };
  const cta = [`HLASUJ O DALŠÍM DÍLU: ${ytText(nextVote.question)}`];
  for (const o of nextVote.options) cta.push(`${o.id}) ${ytText(o.label)}${o.cost ? ` (stojí ${o.cost} ${cur})` : " (zdarma)"}`);
  cta.push(config.voteUrl ? `Hlasuj tady: ${config.voteUrl}` : "Napiš do komentáře písmeno své volby!");
  parts.push(cta.join("\n"));
  if (config.promoLines?.length) parts.push(config.promoLines.map(ytText).join("\n"));
  const hashtags = config.hashtags.slice(0, 15);
  if (config.footer.trim()) parts.push(ytText(config.footer));
  if (hashtags.length) parts.push(hashtags.join(" "));
  let description = parts.filter(Boolean).join("\n\n");
  if (description.length > YT_LIMITS.description) {
    warnings.push(`Popis byl zkrácen na ${YT_LIMITS.description} znaků.`);
    description = truncate(description, YT_LIMITS.description);
  }

  // ── tagy ──
  const cast = episode.cast.map((id) => input.characters.find((c) => c.id === id)).filter((c) => c !== undefined);
  const places = [...new Set(episode.scenes.map((s) => world.locations.find((l) => l.id === s.locationId)?.name).filter((n): n is string => Boolean(n)))];
  const tags = fitTags([...config.baseTags, series, `${series} díl ${episode.episodeNumber}`, ...cast.map((c) => c.nickname ?? c.name), ...places]);

  // ── sociální sítě ──
  const best = input.clips.find((c) => c.kind === "humor") ?? input.clips[0];
  const lead = ytText(episode.hook ?? episode.title);
  const outcome = vote ? (vote.outcome === "funded" ? (vote.cost > 0 ? "Fanoušci rozhodli a kasa to zaplatila." : "Fanoušci rozhodli.") : `Kasa nestačila, platí nouzové řešení: ${vote.appliedLabel}.`) : "";
  const short = truncate(ytText(`${lead} ${series} #${episode.episodeNumber}: ${episode.title}. ${outcome} Další díl vybíráš ty: ${nextVote.question} ${hashtags.slice(0, 3).join(" ")}`), 280);
  const caption = [
    lead,
    best?.quote ? `„${ytText(best.quote.text)}“ – ${best.quote.speaker}` : ytText(episode.logline),
    `Co dál? ${ytText(nextVote.question)} ${nextVote.options.map((o) => `${o.id}) ${ytText(o.label)}`).join(" / ")}. Napiš volbu do komentářů.`,
    hashtags.join(" "),
  ].join("\n\n");
  const community = [
    `Nový díl ${series}: ${episode.title}`,
    ytText(episode.logline),
    vote ? `Minule jste rozhodli: ${ytText(vote.winner.label)}${vote.outcome === "fallback" ? `, jenže kasa nestačila, takže: ${ytText(vote.appliedLabel)}` : ""}.` : "",
    `V kase je ${t.balanceAfterDecision ?? world.treasury.balance} ${cur}.${t.next ? ` Do milníku „${t.next.title}“ chybí ${t.next.missing} ${cur}.` : ""}`,
    `Hlasování: ${ytText(nextVote.question)}`,
    ...nextVote.options.map((o) => `${o.id}) ${ytText(o.label)}${o.cost ? `, ${o.cost} ${cur}` : ", zdarma"}`),
    input.clips.length ? `Nejlepší momenty: ${input.clips.map((c) => `${ytTimestamp(c.startTimeSeconds)} ${c.title}`).join(" · ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  if (!input.chapters.valid) warnings.push(...input.chapters.warnings.filter((w) => w.startsWith("YouTube")));
  if (!episodeTiming(episode).measured) warnings.push("Díl ještě nemá audio – časy v metadatech jsou odhad.");
  return {
    title: titleVariants[0]!,
    titleVariants,
    description,
    tags,
    hashtags,
    language: config.language,
    vote,
    treasury,
    nextVote,
    social: { short, caption, community },
    warnings,
  };
}

function voteSummary({ episode, world, round }: MetadataInput): VoteSummary | null {
  const decision = world.decisionHistory.find((d) => d.episode === episode.episodeNumber && d.roundId === episode.basedOn.roundId);
  const b = episode.basedOn;
  const tally = round ? tallyVotes(round) : [];
  const totalWeight = tally.reduce((s, t) => s + t.weight, 0);
  const pct = (w: number) => (totalWeight > 0 ? Math.round((w / totalWeight) * 100) : 0);
  const options = (round?.options ?? []).map((o) => {
    const t = tally.find((x) => x.optionId === o.id);
    return { optionId: o.id, label: o.label, weight: t?.weight ?? 0, votes: t?.votes ?? 0, sharePercent: pct(t?.weight ?? 0) };
  });
  if (!decision && !round) return null;
  const cost = decision?.cost ?? round?.options.find((o) => o.id === b.winningOptionId)?.cost ?? 0;
  const spent = decision?.spent ?? 0;
  return {
    question: b.question,
    winner: { optionId: b.winningOptionId, label: b.winningLabel, sharePercent: round ? pct(tally.find((t) => t.optionId === b.winningOptionId)?.weight ?? 0) : null },
    options,
    totalWeight: decision?.totalWeight ?? totalWeight,
    totalVotes: tally.reduce((s, t) => s + t.votes, 0),
    method: b.resolutionMethod,
    outcome: b.outcome,
    appliedLabel: b.appliedLabel,
    cost,
    spent,
    shortfall: b.outcome === "fallback" ? Math.max(0, cost - spent) : 0,
  };
}

function treasurySummary({ episode, world }: MetadataInput): TreasurySummary {
  const ledger = world.treasury.ledger.filter((e) => e.refId === episode.basedOn.roundId);
  const reached = world.milestones.filter((m) => m.reached);
  const next = world.milestones
    .filter((m) => !m.reached && m.threshold !== null)
    .sort((a, b) => a.threshold! - b.threshold!)[0];
  return {
    currency: world.treasury.currency,
    balanceAfterDecision: ledger.at(-1)?.balanceAfter ?? null,
    totalRaised: world.treasury.totalRaised,
    milestonesReached: reached.map((m) => ({ title: m.title, episode: m.reachedAtEpisode })),
    reachedThisEpisode: reached.filter((m) => earnedFor(m, episode)).map((m) => m.title),
    next: next ? { title: next.title, threshold: next.threshold!, missing: Math.max(0, next.threshold! - world.treasury.totalRaised) } : null,
  };
}

/**
 * Milník „patří“ k dílu N, když ho odemklo rozhodnutí kola tohoto dílu, nebo ho fanoušci vybrali
 * během hlasování o díle N (to běží, když je hotový díl N-1 → reachedAtEpisode = N-1).
 */
function earnedFor(m: WorldState["milestones"][number], episode: EpisodeScript): boolean {
  if (m.unlockedBy === `decision:${episode.basedOn.roundId}`) return true;
  if (m.unlockedBy === "threshold") return m.reachedAtEpisode === episode.episodeNumber - 1 || m.reachedAtEpisode === episode.episodeNumber;
  return m.reachedAtEpisode === episode.episodeNumber;
}

/**
 * Tagy podle pravidel YouTube: bez duplicit, bez jednoznakových a > 100 znaků,
 * celkem max. 500 znaků (oddělovač se počítá, tag s mezerou jako by byl v uvozovkách: +2).
 */
export function fitTags(raw: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const r of raw) {
    const tag = ytText(r).replace(/[,"]/g, "");
    const key = tag.toLowerCase();
    if (tag.length < 2 || tag.length > 100 || seen.has(key)) continue;
    const cost = tag.length + (tag.includes(" ") ? 2 : 0) + (out.length ? 1 : 0);
    if (total + cost > YT_LIMITS.tags) continue;
    out.push(tag);
    seen.add(key);
    total += cost;
  }
  return out;
}

export function tagsLength(tags: string[]): number {
  return tags.reduce((s, t, i) => s + t.length + (t.includes(" ") ? 2 : 0) + (i ? 1 : 0), 0);
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
