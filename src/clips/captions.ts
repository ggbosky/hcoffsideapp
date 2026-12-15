import type { EpisodeScript } from "../domain";
import { truncate, ytText } from "../publisher/timeline";
import type { ClipKind, ClipsConfig } from "./types";

export interface CaptionInput {
  kind: ClipKind;
  quote: { speaker: string; text: string } | null;
  episode: EpisodeScript;
  seriesTitle: string;
  sceneSummary: string;
  voteUrl: string | null;
  config: ClipsConfig;
}

/**
 * Název, krátký text do obrazu (hook) a popisek klipu pro sociální sítě – podle druhu klipu.
 * Popisek vždy odkazuje na celý díl; klip „vote“ nese otázku, možnosti a výzvu k hlasování.
 */
export function clipCaption(input: CaptionInput): { title: string; hook: string; caption: string; hashtags: string[] } {
  const { kind, quote, episode, seriesTitle, config } = input;
  const ep = `${seriesTitle} – díl ${episode.episodeNumber}: ${ytText(episode.title)}`;
  const q = quote ? `„${truncate(ytText(quote.text), 90)}“ – ${quote.speaker}` : null;
  let title: string;
  let hook: string;
  let body: string;
  switch (kind) {
    case "humor":
      title = q ?? truncate(ytText(input.sceneSummary), 80);
      hook = quote ? truncate(ytText(quote.text), 42) : "Tohle se v klubu fakt stalo";
      // Vtip nese název a titulky v obraze – popisek přidá kontext scény (bez opakování citátu).
      body = `${truncate(ytText(input.sceneSummary), 110)} Celý díl: ${ep}.`;
      break;
    case "twist":
      title = `Zvrat: ${truncate(ytText(input.sceneSummary), 70)}`;
      // Háček dílu je psaný jako teaser – na zvrat sedí nejlíp (když se vejde); jinak konkrétní hláška, ne fráze.
      hook = episode.hook && episode.hook.length <= 42 ? ytText(episode.hook) : "Plán šel do kytek.";
      body = `${truncate(ytText(input.sceneSummary), 120)}${q ? ` ${q}.` : ""} Celý díl: ${ep}.`;
      break;
    case "vote": {
      const question = ytText(episode.nextVote.question);
      const options = episode.nextVote.options.map((o) => `${o.id}) ${ytText(o.label)}`).join(" / ");
      title = `Hlasuj: ${truncate(question, 80)}`;
      // Kontrastní háček: dvě reálné možnosti a jasný pokyn (co přesně udělat).
      hook = "A, nebo B? Rozhoduješ ty.";
      body = `${question} ${options}. Napiš svou volbu ${input.voteUrl ? `na ${input.voteUrl}` : "do komentářů"}, nejvíc hlasů rozhodne o dalším dílu. (${ep})`;
      break;
    }
  }
  return { title: truncate(title, 100), hook: truncate(hook, 42), caption: truncate(body, config.captionMaxChars), hashtags: [...config.hashtags] };
}
