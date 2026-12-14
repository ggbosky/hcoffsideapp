import type { CommunityBrief } from "../community-events/brief";
import type { Character, EpisodeFormat, RecapItem, RoundEvaluation, VotingRound, WorldState } from "../domain";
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
  /**
   * Krok 9: formát dílu – hlavní díl (~8 min) nebo krátký denní díl (45–75 s, rychlý spád, jasná volba).
   * Chybí = hlavní díl s cílovou délkou ze světa.
   */
  format?: FormatBrief;
  /** Krok 9: hlavní díl – krátké díly od posledního hlavního dílu, které má rekapitulovat. */
  recap?: RecapItem[];
  /** Opakovaný pokus: předchozí verze byla kratší než povinné minimum – o kolik ji prodloužit. */
  lengthFeedback?: string;
}

export interface FormatBrief {
  kind: EpisodeFormat;
  targetSec: number;
  minSec: number;
  maxSec: number;
  /** Nejvíc scén (krátký díl) – null = bez omezení. */
  maxScenes: number | null;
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
