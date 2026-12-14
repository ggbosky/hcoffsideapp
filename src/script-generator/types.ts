import type { CommunityBrief } from "../community-events/brief";
import type { Character, RoundEvaluation, VotingRound, WorldState } from "../domain";
import type { LibraryKind, LibraryPick } from "../story-library";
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
  /** Krok 8: schválené komunitní události, které MUSÍ být v dílu (hlasování o detailu, výzvy, milníky, nápady). */
  community?: CommunityBrief[];
  /** Krok 8: čerstvé nápady z katalogu (scény, zvraty, dilemata, nouzová řešení) + motivy, kterým se vyhnout. */
  inspiration?: LibraryPick;
}

/** Položka katalogu, kterou generátor použil (šablona) nebo dostal jako inspiraci (Claude). */
export interface LibraryUse {
  itemId: string;
  kind: LibraryKind | "interlude";
}

export interface GeneratedDraft {
  draft: EpisodeDraft;
  model: string | null;
  usage: { inputTokens: number; outputTokens: number } | null;
  /** Krok 8: co z katalogu nápadů generátor použil / dostal (evidence proti opakování). */
  library?: LibraryUse[];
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
