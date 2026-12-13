import type { Character, VotingRound, WorldState } from "../domain";
import type { EpisodeDraft } from "./draft-schema";

/** Vše, co generátor potřebuje vědět pro napsání dalšího dílu. */
export interface ScriptGenerationInput {
  episodeNumber: number;
  world: WorldState;
  characters: Character[];
  /** Uzavřené kolo s výsledkem – vítězná volba je osou dílu. */
  round: VotingRound;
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
