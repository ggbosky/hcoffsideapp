import type { Character, EpisodeScript, PipelineRun, Voter, VotingRound, WorldState } from "../domain";

/** Sada změn, která se uloží atomicky – buď celá, nebo vůbec. */
export interface ChangeSet {
  world?: WorldState;
  characters?: Character[];
  /** Kola k vložení/aktualizaci (podle id). */
  rounds?: VotingRound[];
  voters?: Voter[];
  /** Díly k vložení/aktualizaci (podle id). */
  episodes?: EpisodeScript[];
  /** Záznamy běhů pipeline k vložení/aktualizaci (podle id). */
  runs?: PipelineRun[];
}

/** Celý stav světa v jednom balíku – zálohy (snapshoty) a návrat zpět (krok 7). */
export interface StateBundle {
  world: WorldState;
  characters: Character[];
  rounds: VotingRound[];
  voters: Voter[];
  episodes: EpisodeScript[];
  runs: PipelineRun[];
}

/**
 * Rozhraní úložiště. MVP používá JSON soubory (JsonFileRepository), ale služby závisí
 * jen na tomto rozhraní – výměna za SQLite/Postgres znamená napsat novou implementaci,
 * kde `commit` = jedna databázová transakce.
 */
export interface Repository {
  /** Připraví úložiště; `seeded: true`, pokud se data právě naplnila ze seedu. */
  init(): Promise<{ seeded: boolean }>;
  /** Smaže běhová data a znovu je naplní ze seed dat. */
  reset(): Promise<void>;

  getWorld(): Promise<WorldState>;
  getCharacters(): Promise<Character[]>;
  listRounds(): Promise<VotingRound[]>;
  getRound(id: string): Promise<VotingRound | null>;
  getVoters(): Promise<Voter[]>;
  listEpisodes(): Promise<EpisodeScript[]>;
  getEpisode(id: string): Promise<EpisodeScript | null>;
  /** Stav běhů pipeline (jeden záznam na díl). */
  listRuns(): Promise<PipelineRun[]>;

  /** Atomicky uloží všechny změny najednou. Při chybě validace se neuloží nic. */
  commit(changes: ChangeSet): Promise<void>;

  /** Celý stav (svět, postavy, kola, hlasující, díly, běhy) – pro zálohu. */
  exportState(): Promise<StateBundle>;
  /** Atomicky nahradí celý stav zálohou (díly, které v záloze nejsou, zmizí). */
  restoreState(state: StateBundle): Promise<void>;
}
