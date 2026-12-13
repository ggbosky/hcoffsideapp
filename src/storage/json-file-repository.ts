import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  CharacterListSchema,
  EpisodeScriptSchema,
  VoterListSchema,
  VotingRoundListSchema,
  WorldStateSchema,
  type Character,
  type EpisodeScript,
  type Voter,
  type VotingRound,
  type WorldState,
} from "../domain";
import type { Repository } from "./repository";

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

/**
 * Úložiště nad lokálními JSON soubory. Každý zápis je atomický (zápis do .tmp + rename)
 * a každé čtení se validuje schématem, takže ruční úpravy dat se poznají hned.
 */
export class JsonFileRepository implements Repository {
  private readonly episodesDir: string;

  constructor(
    private readonly dataDir: string,
    private readonly seedDir: string,
  ) {
    this.episodesDir = path.join(dataDir, "episodes");
  }

  async init(): Promise<void> {
    if (!existsSync(path.join(this.dataDir, FILES.world))) {
      await this.reset();
    }
    await mkdir(this.episodesDir, { recursive: true });
  }

  async reset(): Promise<void> {
    await rm(this.dataDir, { recursive: true, force: true });
    await mkdir(this.episodesDir, { recursive: true });
    for (const key of Object.keys(FILES) as (keyof typeof FILES)[]) {
      const seedPath = path.join(this.seedDir, FILES[key]);
      const data = await readValidated(seedPath, SCHEMAS[key] as z.ZodType<unknown>);
      await writeAtomic(path.join(this.dataDir, FILES[key]), data);
    }
  }

  getWorld(): Promise<WorldState> {
    return readValidated(this.file("world"), WorldStateSchema);
  }
  saveWorld(world: WorldState): Promise<void> {
    return writeAtomic(this.file("world"), WorldStateSchema.parse(world));
  }

  getCharacters(): Promise<Character[]> {
    return readValidated(this.file("characters"), CharacterListSchema);
  }
  saveCharacters(characters: Character[]): Promise<void> {
    return writeAtomic(this.file("characters"), CharacterListSchema.parse(characters));
  }

  listRounds(): Promise<VotingRound[]> {
    return readValidated(this.file("rounds"), VotingRoundListSchema);
  }
  async getRound(id: string): Promise<VotingRound | null> {
    return (await this.listRounds()).find((r) => r.id === id) ?? null;
  }
  async saveRound(round: VotingRound): Promise<void> {
    const rounds = await this.listRounds();
    const idx = rounds.findIndex((r) => r.id === round.id);
    if (idx >= 0) rounds[idx] = round;
    else rounds.push(round);
    await writeAtomic(this.file("rounds"), VotingRoundListSchema.parse(rounds));
  }

  getVoters(): Promise<Voter[]> {
    return readValidated(this.file("voters"), VoterListSchema);
  }
  saveVoters(voters: Voter[]): Promise<void> {
    return writeAtomic(this.file("voters"), VoterListSchema.parse(voters));
  }

  async listEpisodes(): Promise<EpisodeScript[]> {
    if (!existsSync(this.episodesDir)) return [];
    const files = (await readdir(this.episodesDir)).filter((f) => f.endsWith(".json")).sort();
    const episodes = await Promise.all(
      files.map((f) => readValidated(path.join(this.episodesDir, f), EpisodeScriptSchema)),
    );
    return episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
  }
  async getEpisode(id: string): Promise<EpisodeScript | null> {
    if (!/^[a-z0-9-]+$/.test(id)) return null; // ochrana proti path traversal
    const file = path.join(this.episodesDir, `${id}.json`);
    if (!existsSync(file)) return null;
    return readValidated(file, EpisodeScriptSchema);
  }
  saveEpisode(episode: EpisodeScript): Promise<void> {
    const valid = EpisodeScriptSchema.parse(episode);
    return writeAtomic(path.join(this.episodesDir, `${valid.id}.json`), valid);
  }

  private file(key: keyof typeof FILES): string {
    return path.join(this.dataDir, FILES[key]);
  }
}

async function readValidated<T>(file: string, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst ${file}: ${(err as Error).message}`);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Neplatná data v ${file}:\n${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}

async function writeAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tmp, file);
}
