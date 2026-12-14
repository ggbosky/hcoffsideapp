import { existsSync } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  CharacterListSchema,
  CURRENT_SCHEMA_VERSION,
  EpisodeScriptSchema,
  PipelineRunListSchema,
  VoterListSchema,
  VotingRoundListSchema,
  WorldStateSchema,
  type Character,
  type EpisodeScript,
  type PipelineRun,
  type Voter,
  type VotingRound,
  type WorldState,
} from "../domain";
import type { ChangeSet, Repository, StateBundle } from "./repository";

const FILES = {
  world: "world.json",
  characters: "characters.json",
  rounds: "rounds.json",
  voters: "voters.json",
} as const;

const SCHEMAS = {
  world: WorldStateSchema,
  characters: CharacterListSchema,
  rounds: VotingRoundListSchema,
  voters: VoterListSchema,
} as const;

/** Stav běhů pipeline – nevzniká ze seedu; chybějící soubor = žádné záznamy. */
const RUNS_FILE = "pipeline-runs.json";

/** Journal rozpracované transakce – při pádu uprostřed zápisu se po restartu dokončí. */
const JOURNAL = ".transaction.json";

interface PendingWrite {
  /** Cesta relativně k dataDir. */
  file: string;
  /** null = soubor smazat (návrat na zálohu odstraní díly, které v ní nejsou). */
  content: string | null;
}

/**
 * Soubory a složky v DATA_DIR, které reset ze seedu NEMAŽE (krok 7):
 * značka prostředí, zálohy stavu a evidence útraty (peníze utracené jsou utracené).
 */
export const PRESERVED_ON_RESET = [".environment.json", "snapshots", "budget-ledger.json", "analytics.json"];

/**
 * Úložiště nad lokálními JSON soubory.
 *
 * Konzistence:
 *  - každé čtení se validuje schématem,
 *  - `commit()` nejdřív zvaliduje VŠECHNY změny, pak zapíše journal (se fsync),
 *    teprve potom přepisuje soubory (každý přes .tmp + rename) a nakonec journal smaže.
 *    Když proces spadne uprostřed, `init()` journal najde a zápis dokončí → data nikdy
 *    nezůstanou napůl (např. uzavřené kolo bez odečtené kasy).
 */
export class JsonFileRepository implements Repository {
  private readonly episodesDir: string;

  constructor(
    private readonly dataDir: string,
    private readonly seedDir: string,
  ) {
    this.episodesDir = path.join(dataDir, "episodes");
  }

  async init(): Promise<{ seeded: boolean }> {
    await this.recoverJournal();
    const worldFile = this.file("world");
    if (!existsSync(worldFile)) {
      await this.reset();
      return { seeded: true };
    }

    // Data ze starší verze aplikace → záloha a nové naplnění ze seedu.
    const version = (JSON.parse(await readFile(worldFile, "utf8")) as { schemaVersion?: number }).schemaVersion;
    if (version !== CURRENT_SCHEMA_VERSION) {
      const backup = `${this.dataDir}.backup-v${version ?? "?"}-${Date.now()}`;
      await rename(this.dataDir, backup);
      console.warn(`[storage] Běhová data mají verzi ${version}, aplikace ${CURRENT_SCHEMA_VERSION}. Záloha: ${backup}`);
      await this.reset();
      // Značka prostředí a evidence útraty platí dál (zálohy starého formátu zůstanou v záloze složky).
      for (const keep of [".environment.json", "budget-ledger.json", "analytics.json"]) {
        if (existsSync(path.join(backup, keep))) await copyFile(path.join(backup, keep), path.join(this.dataDir, keep));
      }
      return { seeded: true };
    }
    await mkdir(this.episodesDir, { recursive: true });
    return { seeded: false };
  }

  async reset(): Promise<void> {
    if (existsSync(this.dataDir)) {
      for (const entry of await readdir(this.dataDir)) {
        if (!PRESERVED_ON_RESET.includes(entry)) await rm(path.join(this.dataDir, entry), { recursive: true, force: true });
      }
    }
    await mkdir(this.episodesDir, { recursive: true });
    const writes: PendingWrite[] = [];
    for (const key of Object.keys(FILES) as (keyof typeof FILES)[]) {
      const data = await readValidated(path.join(this.seedDir, FILES[key]), SCHEMAS[key] as z.ZodType<unknown>);
      writes.push({ file: FILES[key], content: serialize(data) });
    }
    await this.applyAtomically(writes);
  }

  getWorld(): Promise<WorldState> {
    return readValidated(this.file("world"), WorldStateSchema);
  }
  getCharacters(): Promise<Character[]> {
    return readValidated(this.file("characters"), CharacterListSchema);
  }
  listRounds(): Promise<VotingRound[]> {
    return readValidated(this.file("rounds"), VotingRoundListSchema);
  }
  async getRound(id: string): Promise<VotingRound | null> {
    return (await this.listRounds()).find((r) => r.id === id) ?? null;
  }
  getVoters(): Promise<Voter[]> {
    return readValidated(this.file("voters"), VoterListSchema);
  }

  async listEpisodes(): Promise<EpisodeScript[]> {
    if (!existsSync(this.episodesDir)) return [];
    const files = (await readdir(this.episodesDir)).filter((f) => f.endsWith(".json"));
    const episodes = await Promise.all(files.map((f) => readValidated(path.join(this.episodesDir, f), EpisodeScriptSchema)));
    return episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  }
  async getEpisode(id: string): Promise<EpisodeScript | null> {
    if (!/^[a-z0-9-]+$/.test(id)) return null; // ochrana proti path traversal
    const file = path.join(this.episodesDir, `${id}.json`);
    if (!existsSync(file)) return null;
    return readValidated(file, EpisodeScriptSchema);
  }

  async listRuns(): Promise<PipelineRun[]> {
    const file = path.join(this.dataDir, RUNS_FILE);
    if (!existsSync(file)) return [];
    return readValidated(file, PipelineRunListSchema);
  }

  async commit(changes: ChangeSet): Promise<void> {
    // 1) Validace všeho předem – nevalidní změna nezpůsobí žádný zápis.
    const writes: PendingWrite[] = [];
    if (changes.world) writes.push({ file: FILES.world, content: serialize(WorldStateSchema.parse(changes.world)) });
    if (changes.characters) {
      writes.push({ file: FILES.characters, content: serialize(CharacterListSchema.parse(changes.characters)) });
    }
    if (changes.voters) writes.push({ file: FILES.voters, content: serialize(VoterListSchema.parse(changes.voters)) });
    if (changes.rounds?.length) {
      const rounds = await this.listRounds();
      for (const r of changes.rounds) {
        const idx = rounds.findIndex((x) => x.id === r.id);
        if (idx >= 0) rounds[idx] = r;
        else rounds.push(r);
      }
      writes.push({ file: FILES.rounds, content: serialize(VotingRoundListSchema.parse(rounds)) });
    }
    for (const ep of changes.episodes ?? []) {
      const valid = EpisodeScriptSchema.parse(ep);
      writes.push({ file: path.join("episodes", `${valid.id}.json`), content: serialize(valid) });
    }
    if (changes.runs?.length) {
      const runs = await this.listRuns();
      for (const r of changes.runs) {
        const idx = runs.findIndex((x) => x.id === r.id);
        if (idx >= 0) runs[idx] = r;
        else runs.push(r);
      }
      runs.sort((a, b) => a.episodeNumber - b.episodeNumber);
      writes.push({ file: RUNS_FILE, content: serialize(PipelineRunListSchema.parse(runs)) });
    }
    if (writes.length) await this.applyAtomically(writes);
  }

  async exportState(): Promise<StateBundle> {
    const [world, characters, rounds, voters, episodes, runs] = await Promise.all([
      this.getWorld(),
      this.getCharacters(),
      this.listRounds(),
      this.getVoters(),
      this.listEpisodes(),
      this.listRuns(),
    ]);
    return { world, characters, rounds, voters, episodes, runs };
  }

  async restoreState(state: StateBundle): Promise<void> {
    // Validace všeho předem – nevalidní záloha nezpůsobí žádný zápis.
    const writes: PendingWrite[] = [
      { file: FILES.world, content: serialize(WorldStateSchema.parse(state.world)) },
      { file: FILES.characters, content: serialize(CharacterListSchema.parse(state.characters)) },
      { file: FILES.rounds, content: serialize(VotingRoundListSchema.parse(state.rounds)) },
      { file: FILES.voters, content: serialize(VoterListSchema.parse(state.voters)) },
      { file: RUNS_FILE, content: serialize(PipelineRunListSchema.parse([...state.runs].sort((a, b) => a.episodeNumber - b.episodeNumber))) },
    ];
    const keep = new Set<string>();
    for (const ep of state.episodes) {
      const valid = EpisodeScriptSchema.parse(ep);
      keep.add(`${valid.id}.json`);
      writes.push({ file: path.join("episodes", `${valid.id}.json`), content: serialize(valid) });
    }
    if (existsSync(this.episodesDir)) {
      for (const f of await readdir(this.episodesDir)) {
        if (f.endsWith(".json") && !keep.has(f)) writes.push({ file: path.join("episodes", f), content: null });
      }
    }
    await this.applyAtomically(writes);
  }

  private async applyAtomically(writes: PendingWrite[]): Promise<void> {
    const journal = path.join(this.dataDir, JOURNAL);
    await writeDurable(journal, JSON.stringify({ createdAt: new Date().toISOString(), writes }));
    await this.replay(writes);
    await rm(journal, { force: true });
  }

  private async replay(writes: PendingWrite[]): Promise<void> {
    for (const w of writes) {
      const target = path.join(this.dataDir, w.file);
      if (w.content === null) {
        await rm(target, { force: true });
        continue;
      }
      await mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      await writeDurable(tmp, w.content);
      await rename(tmp, target);
    }
  }

  /** Dokončí transakci přerušenou pádem procesu (zápis je idempotentní). */
  private async recoverJournal(): Promise<void> {
    const journal = path.join(this.dataDir, JOURNAL);
    if (!existsSync(journal)) return;
    let parsed: { writes: PendingWrite[] } | null = null;
    try {
      parsed = JSON.parse(await readFile(journal, "utf8"));
    } catch {
      // Journal se nedopsal → žádný datový soubor se ještě nezačal přepisovat; stačí ho zahodit.
    }
    if (parsed?.writes) {
      console.warn(`[storage] Dokončuji přerušenou transakci (${parsed.writes.length} souborů).`);
      await this.replay(parsed.writes);
    }
    await rm(journal, { force: true });
  }

  private file(key: keyof typeof FILES): string {
    return path.join(this.dataDir, FILES[key]);
  }
}

const serialize = (data: unknown) => `${JSON.stringify(data, null, 2)}\n`;

async function readValidated<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst ${file}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná data v ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** Zápis s fsync – data jsou na disku dřív, než pokračujeme. */
async function writeDurable(file: string, content: string): Promise<void> {
  const handle = await open(file, "w");
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
}
