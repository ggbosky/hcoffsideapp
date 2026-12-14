import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StateBundle } from "../storage/repository";
import { AppError, notFound } from "../shared/errors";

/*
 * Zálohy stavu světa (DATA_DIR/snapshots/<id>.json): svět, postavy, kasa, kola, hlasující, díly a běhy.
 * Každá záloha je jeden soubor s manifestem a kontrolním součtem – zapisuje se přes .tmp + rename,
 * takže nikdy nevznikne napůl zapsaná záloha.
 */

export const SNAPSHOT_REASONS = ["manual", "before_close", "before_fix_pacing", "before_reset", "before_rollback"] as const;
export type SnapshotReason = (typeof SNAPSHOT_REASONS)[number];

export const REASON_LABELS: Record<SnapshotReason, string> = {
  manual: "Ruční záloha",
  before_close: "Před uzavřením kola a zápisem dílu",
  before_fix_pacing: "Před úpravou tempa dílu",
  before_reset: "Před resetem dat",
  before_rollback: "Před návratem na zálohu",
};

export interface SnapshotSummary {
  episodes: number;
  lastEpisodeId: string | null;
  lastEpisodeTitle: string | null;
  activeRoundId: string | null;
  activeRoundStatus: string | null;
  treasury: number;
  currency: string;
  rounds: number;
  voters: number;
  milestonesReached: number;
}

export interface SnapshotManifest {
  id: string;
  createdAt: string;
  reason: SnapshotReason;
  label: string;
  note: string | null;
  trigger: string;
  environment: string;
  schemaVersion: number;
  checksum: string;
  sizeBytes: number;
  summary: SnapshotSummary;
}

interface SnapshotFile {
  version: 1;
  manifest: SnapshotManifest;
  state: StateBundle;
}

export const SNAPSHOT_DIR = "snapshots";

export const stateChecksum = (state: StateBundle) => createHash("sha256").update(JSON.stringify(state)).digest("hex");

export function summarize(state: StateBundle): SnapshotSummary {
  const last = [...state.episodes].sort((a, b) => a.episodeNumber - b.episodeNumber).at(-1) ?? null;
  const active = state.world.activeRoundId ? state.rounds.find((r) => r.id === state.world.activeRoundId) : null;
  return {
    episodes: state.episodes.length,
    lastEpisodeId: last?.id ?? null,
    lastEpisodeTitle: last?.title ?? null,
    activeRoundId: state.world.activeRoundId ?? null,
    activeRoundStatus: active?.status ?? null,
    treasury: state.world.treasury.balance,
    currency: state.world.treasury.currency,
    rounds: state.rounds.length,
    voters: state.voters.length,
    milestonesReached: state.world.milestones.filter((m) => m.reached).length,
  };
}

const ID_RE = /^snap-[0-9]{8}T[0-9]{6}(?:[0-9]{3})?Z-[a-z_]+(?:-[0-9]+)?$/;

export class SnapshotStore {
  readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, SNAPSHOT_DIR);
  }

  async create(state: StateBundle, meta: { reason: SnapshotReason; note: string | null; trigger: string; environment: string; now: string }): Promise<SnapshotManifest> {
    await mkdir(this.dir, { recursive: true });
    const stamp = meta.now.replace(/[-:]/g, "").replace(/\.(\d{3})Z$/, "$1Z").replace(/\.\d+Z$/, "Z");
    let id = `snap-${stamp}-${meta.reason}`;
    for (let i = 2; existsSync(this.file(id)); i++) id = `snap-${stamp}-${meta.reason}-${i}`;
    const manifest: SnapshotManifest = {
      id,
      createdAt: meta.now,
      reason: meta.reason,
      label: REASON_LABELS[meta.reason],
      note: meta.note,
      trigger: meta.trigger,
      environment: meta.environment,
      schemaVersion: state.world.schemaVersion,
      checksum: stateChecksum(state),
      sizeBytes: 0,
      summary: summarize(state),
    };
    const body = (m: SnapshotManifest) => `${JSON.stringify({ version: 1, manifest: m, state } satisfies SnapshotFile)}\n`;
    manifest.sizeBytes = Buffer.byteLength(body(manifest));
    const file = this.file(id);
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, body(manifest), "utf8");
    await rename(tmp, file);
    return manifest;
  }

  /** Zálohy od nejnovější. Poškozené soubory se přeskočí (a nahlásí). */
  async list(): Promise<SnapshotManifest[]> {
    if (!existsSync(this.dir)) return [];
    const out: SnapshotManifest[] = [];
    for (const f of await readdir(this.dir)) {
      if (!f.endsWith(".json")) continue;
      try {
        const data = JSON.parse(await readFile(path.join(this.dir, f), "utf8")) as SnapshotFile;
        if (data.version === 1 && data.manifest?.id) out.push(data.manifest);
      } catch (err) {
        console.warn(`[snapshots] Poškozená záloha ${f}: ${(err as Error).message}`);
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  }

  /** Najde zálohu podle id, „latest“, „previous“ (předposlední) nebo jednoznačného začátku id. */
  async resolve(ref: string): Promise<SnapshotManifest> {
    const all = await this.list();
    if (!all.length) throw notFound("Záloha stavu (zatím žádná není)");
    if (ref === "latest") return all[0]!;
    if (ref === "previous") {
      if (all.length < 2) throw notFound("Předposlední záloha");
      return all[1]!;
    }
    const exact = all.find((m) => m.id === ref);
    if (exact) return exact;
    const prefix = all.filter((m) => m.id.startsWith(ref));
    if (prefix.length === 1) return prefix[0]!;
    if (prefix.length > 1) throw new AppError(`Označení „${ref}“ odpovídá ${prefix.length} zálohám – upřesni id.`, 400, "ambiguous_snapshot");
    throw notFound(`Záloha ${ref}`);
  }

  /** Načte zálohu a ověří kontrolní součet (poškozená záloha se nikdy neobnoví). */
  async read(id: string): Promise<{ manifest: SnapshotManifest; state: StateBundle }> {
    if (!ID_RE.test(id)) throw notFound(`Záloha ${id}`);
    const file = this.file(id);
    if (!existsSync(file)) throw notFound(`Záloha ${id}`);
    const data = JSON.parse(await readFile(file, "utf8")) as SnapshotFile;
    if (data.version !== 1) throw new AppError(`Záloha ${id} má neznámý formát.`, 422, "snapshot_invalid");
    const sum = stateChecksum(data.state);
    if (sum !== data.manifest.checksum) {
      throw new AppError(`Záloha ${id} je poškozená (kontrolní součet nesedí) – obnovit ji nelze.`, 422, "snapshot_corrupted");
    }
    return { manifest: data.manifest, state: data.state };
  }

  /** Ponechá `keep` nejnovějších automatických záloh; ruční se nemažou. */
  async prune(keep: number): Promise<string[]> {
    const auto = (await this.list()).filter((m) => m.reason !== "manual");
    const drop = auto.slice(keep);
    for (const m of drop) await rm(this.file(m.id), { force: true });
    return drop.map((m) => m.id);
  }

  async remove(id: string): Promise<void> {
    if (!ID_RE.test(id) || !existsSync(this.file(id))) throw notFound(`Záloha ${id}`);
    await rm(this.file(id), { force: true });
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.json`);
  }
}
