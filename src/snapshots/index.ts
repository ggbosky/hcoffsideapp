import { existsSync } from "node:fs";
import { mkdir, rename } from "node:fs/promises";
import path from "node:path";
import { CURRENT_SCHEMA_VERSION } from "../domain";
import { AppError } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import type { StateBundle } from "../storage/repository";
import { SnapshotStore, type SnapshotManifest, type SnapshotReason } from "./store";

export * from "./config";
export * from "./store";

/** Co by návrat na zálohu změnil oproti současnému stavu. */
export interface SnapshotDiff {
  /** Díly, které po návratu zmizí (vznikly po záloze). */
  episodesRemoved: string[];
  /** Díly, které záloha vrátí (mezitím smazané). */
  episodesRestored: string[];
  /** Díly, jejichž obsah se vrátí do stavu ze zálohy (např. audio/video/úprava tempa). */
  episodesReverted: string[];
  /** Kola, která po návratu zmizí, a kola, která se znovu otevřou. */
  roundsRemoved: string[];
  roundsReopened: string[];
  treasury: { from: number; to: number };
  voters: { from: number; to: number };
  votes: { from: number; to: number };
  /** Díly zveřejněné naostro, kterých by se návrat dotkl (bez --force se odmítne). */
  livePublished: string[];
  identical: boolean;
}

const votesIn = (s: StateBundle) => s.rounds.reduce((n, r) => n + r.votes.length, 0);

export function diffStates(current: StateBundle, target: StateBundle): SnapshotDiff {
  const cur = new Map(current.episodes.map((e) => [e.id, e]));
  const tgt = new Map(target.episodes.map((e) => [e.id, e]));
  const episodesRemoved = [...cur.keys()].filter((id) => !tgt.has(id)).sort();
  const episodesRestored = [...tgt.keys()].filter((id) => !cur.has(id)).sort();
  const episodesReverted = [...tgt.keys()].filter((id) => cur.has(id) && JSON.stringify(cur.get(id)) !== JSON.stringify(tgt.get(id))).sort();
  const curRounds = new Map(current.rounds.map((r) => [r.id, r]));
  const tgtRounds = new Map(target.rounds.map((r) => [r.id, r]));
  const roundsRemoved = [...curRounds.keys()].filter((id) => !tgtRounds.has(id));
  const roundsReopened = [...tgtRounds.values()].filter((r) => r.status === "open" && curRounds.get(r.id)?.status === "closed").map((r) => r.id);
  const touched = new Set([...episodesRemoved, ...episodesReverted]);
  const livePublished = current.runs
    .filter((r) => r.publication && !r.publication.dryRun)
    .map((r) => current.episodes.find((e) => e.episodeNumber === r.episodeNumber)?.id ?? `ep-${String(r.episodeNumber).padStart(3, "0")}`)
    .filter((id) => touched.has(id));
  const diff: SnapshotDiff = {
    episodesRemoved,
    episodesRestored,
    episodesReverted,
    roundsRemoved,
    roundsReopened,
    treasury: { from: current.world.treasury.balance, to: target.world.treasury.balance },
    voters: { from: current.voters.length, to: target.voters.length },
    votes: { from: votesIn(current), to: votesIn(target) },
    livePublished,
    identical: false,
  };
  diff.identical = JSON.stringify(current) === JSON.stringify(target);
  return diff;
}

/** Vytvoří zálohu aktuálního stavu. Volat POD zámkem aplikace (konzistentní stav). */
export async function takeSnapshot(
  ctx: ServiceContext,
  reason: SnapshotReason,
  opts: { note?: string | null; trigger?: string } = {},
): Promise<SnapshotManifest> {
  const store = new SnapshotStore(ctx.config.dataDir);
  const manifest = await store.create(await ctx.repo.exportState(), {
    reason,
    note: opts.note?.trim() || null,
    trigger: opts.trigger ?? "manual",
    environment: ctx.config.environment.name,
    now: nowIso(ctx),
  });
  await store.prune(ctx.config.operations.snapshots.keep);
  return manifest;
}

export interface RollbackResult {
  snapshot: SnapshotManifest;
  /** Záloha stavu těsně před návratem (dá se na ni vrátit zpět). */
  safety: SnapshotManifest | null;
  diff: SnapshotDiff;
  /** Výstupy (audio, video, balíčky) dílů, které po návratu zmizely – přesunuté stranou, ne smazané. */
  movedOutputs: { episodeId: string; to: string }[];
  /** Kolo, kterému mezitím vypršel čas, dostalo nový termín (jinak by se hned znovu uzavřelo). */
  extendedRound: { id: string; closesAt: string } | null;
}

/**
 * Návrat stavu světa na zálohu. Volat POD zámkem aplikace. Kroky:
 *  1. ověření zálohy (kontrolní součet, verze schématu), 2. ochrana naostro zveřejněných dílů,
 *  3. bezpečnostní záloha současného stavu, 4. atomická výměna stavu,
 *  5. výstupy zmizelých dílů → OUTPUT_DIR/rolled-back/… (nic se nemaže).
 * Evidence útraty (rozpočet) se nevrací – utracené peníze jsou utracené.
 */
export async function rollbackToSnapshot(
  ctx: ServiceContext,
  ref: string,
  opts: { force?: boolean; trigger?: string; safetySnapshot?: boolean } = {},
): Promise<RollbackResult> {
  const store = new SnapshotStore(ctx.config.dataDir);
  const manifest = await store.resolve(ref);
  const { state } = await store.read(manifest.id);
  if (manifest.schemaVersion !== CURRENT_SCHEMA_VERSION) {
    throw new AppError(`Záloha ${manifest.id} je ze schématu v${manifest.schemaVersion}, aplikace používá v${CURRENT_SCHEMA_VERSION} – obnovit ji nelze.`, 409, "snapshot_schema");
  }
  const current = await ctx.repo.exportState();
  const diff = diffStates(current, state);
  if (diff.livePublished.length && !opts.force) {
    throw new AppError(
      `Návrat na ${manifest.id} by změnil naostro zveřejněné díly (${diff.livePublished.join(", ")}). Video na platformě zůstane – pokud to opravdu chceš, použij --force.`,
      409,
      "rollback_published",
    );
  }

  const safety = opts.safetySnapshot === false || diff.identical ? null : await takeSnapshot(ctx, "before_rollback", { note: `Před návratem na ${manifest.id}`, trigger: opts.trigger });

  // Kolo, kterému mezitím vypršel čas: nový termín, aby ho plánovač hned znovu neuzavřel.
  const target: StateBundle = structuredClone(state);
  let extendedRound: RollbackResult["extendedRound"] = null;
  const active = target.world.activeRoundId ? target.rounds.find((r) => r.id === target.world.activeRoundId) : null;
  const now = ctx.clock();
  if (active && active.status === "open" && Date.parse(active.closesAt) <= now.getTime()) {
    active.closesAt = new Date(now.getTime() + ctx.config.operations.snapshots.reopenGraceMinutes * 60_000).toISOString();
    extendedRound = { id: active.id, closesAt: active.closesAt };
  }
  await ctx.repo.restoreState(target);

  const movedOutputs: RollbackResult["movedOutputs"] = [];
  if (diff.episodesRemoved.length) {
    const stamp = nowIso(ctx).replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
    const dest = path.join(ctx.config.outputDir, "rolled-back", `${stamp}-${manifest.id}`);
    for (const id of diff.episodesRemoved) {
      const src = path.join(ctx.config.outputDir, "episodes", id);
      if (!existsSync(src)) continue;
      await mkdir(dest, { recursive: true });
      await rename(src, path.join(dest, id));
      movedOutputs.push({ episodeId: id, to: path.relative(ctx.config.outputDir, path.join(dest, id)).split(path.sep).join("/") });
    }
  }
  return { snapshot: manifest, safety, diff, movedOutputs, extendedRound };
}

export function formatSnapshotList(list: SnapshotManifest[]): string {
  if (!list.length) return "Zatím žádná záloha. Vytvoř ji: npm run cli -- snapshot";
  const lines = ["id                                              kdy                   důvod                                  díly  kasa      kolo"];
  for (const m of list) {
    const s = m.summary;
    lines.push(
      `${m.id.padEnd(46)}  ${m.createdAt.slice(0, 19).replace("T", " ")}   ${m.label.slice(0, 37).padEnd(37)}  ${String(s.episodes).padStart(4)}  ${String(s.treasury).padStart(5)} ${s.currency.padEnd(4)} ${s.activeRoundId ?? "–"}${s.activeRoundStatus ? ` (${s.activeRoundStatus})` : ""}${m.note ? `\n${" ".repeat(48)}📝 ${m.note}` : ""}`,
    );
  }
  return lines.join("\n");
}

export function formatDiff(d: SnapshotDiff, currency: string): string[] {
  if (d.identical) return ["Stav je shodný se zálohou – není co vracet."];
  const out: string[] = [];
  if (d.episodesRemoved.length) out.push(`Zmizí díly: ${d.episodesRemoved.join(", ")}`);
  if (d.episodesRestored.length) out.push(`Vrátí se díly: ${d.episodesRestored.join(", ")}`);
  if (d.episodesReverted.length) out.push(`Díly se vrátí do stavu ze zálohy: ${d.episodesReverted.join(", ")}`);
  if (d.roundsReopened.length) out.push(`Znovu otevřená kola: ${d.roundsReopened.join(", ")}`);
  if (d.roundsRemoved.length) out.push(`Zmizí kola: ${d.roundsRemoved.join(", ")}`);
  out.push(`Kasa: ${d.treasury.from} → ${d.treasury.to} ${currency} · hlasy: ${d.votes.from} → ${d.votes.to} · hlasující: ${d.voters.from} → ${d.voters.to}`);
  if (d.livePublished.length) out.push(`⚠ Dotkne se naostro zveřejněných dílů: ${d.livePublished.join(", ")}`);
  return out;
}
