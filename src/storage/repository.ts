import type { Character, EpisodeScript, Voter, VotingRound, WorldState } from "../domain";

/**
 * Rozhraní úložiště. MVP používá JSON soubory (JsonFileRepository), ale služby závisí
 * jen na tomto rozhraní – výměna za SQLite/Postgres/KV znamená napsat novou implementaci.
 */
export interface Repository {
  init(): Promise<void>;
  /** Smaže běhová data a znovu je naplní ze seed dat. */
  reset(): Promise<void>;

  getWorld(): Promise<WorldState>;
  saveWorld(world: WorldState): Promise<void>;

  getCharacters(): Promise<Character[]>;
  saveCharacters(characters: Character[]): Promise<void>;

  listRounds(): Promise<VotingRound[]>;
  getRound(id: string): Promise<VotingRound | null>;
  saveRound(round: VotingRound): Promise<void>;

  getVoters(): Promise<Voter[]>;
  saveVoters(voters: Voter[]): Promise<void>;

  listEpisodes(): Promise<EpisodeScript[]>;
  getEpisode(id: string): Promise<EpisodeScript | null>;
  saveEpisode(episode: EpisodeScript): Promise<void>;
}
