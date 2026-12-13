import type { Character, RoundEvaluation, VotingRound, WorldState } from "../domain";
import type { EpisodeDraft } from "./draft-schema";

/** Vše, co generátor potřebuje vědět pro napsání dalšího dílu. */
export interface ScriptGenerationInput {
  episodeNumber: number;
  /** Svět PO uplatnění výsledku kola (kasa už je ponížená o cenu, příznaky nastavené). */
  world: WorldState;
  characters: Character[];
  /** Uzavřené kolo. */
  round: VotingRound;
  /** Výsledek closeVotingRound() – co vyhrálo a zda se to podařilo zaplatit (osa dílu). */
  evaluation: RoundEvaluation;
}

export interface GeneratedDraft {
  draft: EpisodeDraft;
  model: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
}

/** Společné rozhraní generátorů – Claude i offline šablona jsou zaměnitelné. */
export interface ScriptGenerator {
  readonly mode: "claude" | "template";
  generate(input: ScriptGenerationInput): Promise<GeneratedDraft>;
}

export class ScriptGenerationError extends Error {
  constructor(message: string, override readonly cause?: unknown) {
    super(message);
    this.name = "ScriptGenerationError";
  }
}
