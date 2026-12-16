import type { EpisodeScript, WorldState } from "../domain";
import type { DistributionAsset, DistributionConfig, PlatformConfig, PlatformId } from "./config";
import type { PlatformTexts } from "./schema";

/*
 * Texty pro platformy – ČISTÉ funkce nad dílem.
 *   style long  (YouTube, Facebook, web): název, shrnutí dílu, rekapitulace, kapitoly, výzva k hlasování s odkazem
 *   style short (Shorts, TikTok, Reels):  háček + jasná volba A/B + hashtagy, bez dlouhého popisu
 * Upoutávka (teaser) odkazuje na hlavní díl; krátký denní díl vyzývá hlasovat hned.
 */

export interface TextsInput {
  episode: Pick<EpisodeScript, "id" | "episodeNumber" | "title" | "logline" | "synopsis" | "nextVote" | "format" | "recap" | "basedOn">;
  world: Pick<WorldState, "series">;
  platformId: PlatformId;
  platform: PlatformConfig;
  asset: DistributionAsset;
  cta: DistributionConfig["cta"];
  voteUrl: string | null;
  /** Řádky s odkazem na obchod a sítě (long = celé odkazy, short = stručně). */
  promo?: { long: string[]; short: string[] };
  /** Kapitoly hlavního dílu („0:00 Úvod“…) – jen styl long. */
  chapters?: string[];
}

const fill = (tpl: string, vars: Record<string, string | number>) =>
  tpl
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
    .replace(/\s+/g, " ")
    .trim();

export const clip = (text: string, max: number) => (max > 0 && text.length > max ? `${text.slice(0, Math.max(1, max - 1)).trimEnd()}…` : text);

export function platformTexts(input: TextsInput): PlatformTexts {
  const { episode: ep, platform, asset } = input;
  const warnings: string[] = [];
  const series = input.world.series.title;
  const options = ep.nextVote.options.map((o) => `${o.id}) ${o.label}`).join(" nebo ");
  const voteUrl = input.voteUrl ?? "webu seriálu (odkaz v profilu)";
  if (!input.voteUrl) warnings.push("Chybí publish.metadata.voteUrl – výzva odkazuje obecně na web seriálu.");
  const vars = { voteUrl, question: ep.nextVote.question, options, series, n: ep.episodeNumber };
  const long = platform.style === "long";
  const ctaTpl = (long ? (platform.cta?.long ?? input.cta.long) : (platform.cta?.short ?? input.cta.short)) ?? "";
  const cta = fill(ctaTpl, vars);
  const hashtags = platform.hashtags.slice(0, platform.maxHashtags);

  const kindLabel = asset === "daily_short" ? "krátký díl" : asset === "teaser" ? "upoutávka" : "díl";
  const hook =
    asset === "teaser"
      ? `Nový díl ${series}: ${ep.title}! Celý díl najdete na YouTube.`
      : asset === "daily_short"
        ? ep.basedOn.outcome === "funded"
          ? `Fanoušci rozhodli: ${ep.basedOn.winningLabel}! A hned je tu další volba…`
          : `Fanoušci chtěli „${ep.basedOn.winningLabel}“, kasa nestačila – ${ep.basedOn.appliedLabel}. A hned je tu další volba…`
        : ep.logline;

  let title: string | null = null;
  if (platform.titleMax > 0) {
    const base = asset === "full_episode" ? `${ep.title} | ${series} – díl ${ep.episodeNumber}` : `${ep.title} 🏒 ${series} #${ep.episodeNumber}`;
    title = clip(base, platform.titleMax);
    if (base.length > platform.titleMax) warnings.push(`Název zkrácen na ${platform.titleMax} znaků.`);
  }

  const parts: string[] = [];
  if (long) {
    parts.push(hook, "");
    parts.push(asset === "daily_short" ? `Krátký denní díl seriálu ${series}. ${ep.synopsis.replace(/^Krátký denní díl\.\s*/, "")}` : ep.synopsis);
    if (ep.recap?.length) parts.push("", "Minule v krátkých dílech:", ...ep.recap.map((r) => `• díl ${r.episode} – ${r.title}`));
    if (input.chapters?.length && asset === "full_episode") parts.push("", "Kapitoly:", ...input.chapters);
    parts.push("", cta);
    if (input.promo?.long.length) parts.push("", ...input.promo.long);
    if (hashtags.length) parts.push("", hashtags.join(" "));
  } else {
    parts.push(hook, cta);
    if (input.promo?.short.length) parts.push(input.promo.short.join("\n"));
    if (hashtags.length) parts.push(hashtags.join(" "));
  }
  let caption = parts.join(long ? "\n" : "\n\n").replace(/\n{3,}/g, "\n\n").trim();
  if (caption.length > platform.captionMax) {
    // Výzva a hashtagy jsou důležitější než konec shrnutí – zkracuje se text před nimi.
    const tail = `\n\n${cta}${hashtags.length ? `\n\n${hashtags.join(" ")}` : ""}`;
    caption = `${clip(caption.slice(0, Math.max(0, caption.indexOf(cta))).trim(), Math.max(20, platform.captionMax - tail.length))}${tail}`.slice(0, platform.captionMax);
    warnings.push(`Popisek zkrácen na ${platform.captionMax} znaků.`);
  }
  const firstComment = platform.firstComment
    ? `🗳 ${ep.nextVote.question}\n${ep.nextVote.options.map((o) => `${o.id} – ${o.label}`).join("\n")}\nHlasujte na ${voteUrl} (${kindLabel} ${ep.episodeNumber}).`
    : null;
  return { title, caption, hook, cta, hashtags, firstComment, warnings };
}

/** Textový soubor pro ruční nahrání (episodes/<id>/distribution/<platforma>-<výstup>.txt). */
export function textsToFile(platformLabel: string, asset: DistributionAsset, t: PlatformTexts, file: string | null): string {
  const out = [`# ${platformLabel} – ${asset}`, ""];
  if (file) out.push(`Video: ${file}`, "");
  if (t.title) out.push("## Název", t.title, "");
  out.push("## Popisek", t.caption, "");
  if (t.firstComment) out.push("## Připnutý komentář", t.firstComment, "");
  if (t.warnings.length) out.push("## Upozornění", ...t.warnings.map((w) => `- ${w}`), "");
  return `${out.join("\n").trimEnd()}\n`;
}
