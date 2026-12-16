import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readClipsManifest } from "../clips";
import { episodeFormat, FORMAT_LABEL, type EpisodeScript } from "../domain";
import { episodeOutputDir } from "../pipeline/paths";
import { buildChapters } from "../publisher/chapters";
import { AppError, conflict, notFound } from "../shared/errors";
import type { ServiceContext } from "../shared/context";
import { Mutex } from "../shared/mutex";
import { assetsForEpisode, canTransition, entryId, formatLocal, nextFreeSlot, platformBlockers, platformsFor, sortEntries } from "./calendar";
import type { DistributionAsset, PlatformId } from "./config";
import { DISTRIBUTION_FILE, DistributionStoreSchema, STATUS_LABEL, type DistributionEntry, type DistributionStatus, type DistributionStore } from "./schema";
import { platformTexts, textsToFile } from "./texts";

export * from "./config";
export * from "./schema";
export * from "./calendar";
export * from "./texts";

const empty = (): DistributionStore => ({ version: 1, updatedAt: null, entries: [] });

export async function readDistribution(dataDir: string): Promise<DistributionStore> {
  const file = path.join(dataDir, DISTRIBUTION_FILE);
  if (!existsSync(file)) return empty();
  const parsed = DistributionStoreSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`Neplatný publikační kalendář ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function writeDistribution(dataDir: string, data: DistributionStore): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, DISTRIBUTION_FILE);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  await writeFile(tmp, `${JSON.stringify(DistributionStoreSchema.parse(data), null, 2)}\n`, "utf8");
  await rename(tmp, file);
}

export interface DistributionFilter {
  episodeId?: string;
  platform?: PlatformId;
  status?: DistributionStatus;
}

export interface DistributionView {
  timezone: string;
  entries: DistributionEntry[];
  counts: Record<DistributionStatus, number>;
  platforms: { id: PlatformId; label: string; enabled: boolean; accepts: DistributionAsset[]; aspect: string | null }[];
}

/**
 * Publikační kalendář (krok 9): fronta výstupů pro každou platformu zvlášť se stavem
 * prepared → scheduled → published (nebo skipped). Data v DATA_DIR/distribution.json,
 * texty pro ruční i automatické nahrání v OUTPUT_DIR/episodes/<id>/distribution/.
 * Zápisy serializuje vlastní zámek (nezávisle na zámku aplikace).
 */
export class DistributionService {
  private readonly lock = new Mutex();
  constructor(private readonly ctx: ServiceContext) {}

  private get cfg() {
    return this.ctx.config.distribution;
  }
  private now() {
    return this.ctx.clock().toISOString();
  }

  async list(filter: DistributionFilter = {}): Promise<DistributionView> {
    const data = await readDistribution(this.ctx.config.dataDir);
    const entries = sortEntries(
      data.entries.filter((e) => (!filter.episodeId || e.episodeId === filter.episodeId) && (!filter.platform || e.platform === filter.platform) && (!filter.status || e.status === filter.status)),
    );
    const counts = { prepared: 0, scheduled: 0, published: 0, skipped: 0 };
    for (const e of entries) counts[e.status]++;
    const platforms = (Object.entries(this.cfg.platforms) as [PlatformId, (typeof this.cfg.platforms)[PlatformId]][]).map(([id, p]) => ({
      id,
      label: p.label,
      enabled: p.enabled,
      accepts: p.accepts,
      aspect: p.aspect,
    }));
    return { timezone: this.cfg.timezone, entries, counts, platforms };
  }

  /**
   * Připraví (nebo obnoví) výstupy dílu pro všechny povolené platformy: soubor, limity platformy,
   * texty (název, popisek, CTA, hashtagy, připnutý komentář). Stav, termín a URL už plánovaných
   * a zveřejněných výstupů zůstávají; aktualizují se jen texty a soubor u nezveřejněných.
   */
  plan(episodeId: string): Promise<DistributionEntry[]> {
    return this.lock.run(async () => {
      const { repo, config } = this.ctx;
      const episode = await repo.getEpisode(episodeId);
      if (!episode) throw notFound(`Díl ${episodeId}`);
      const [world, runs, clips] = await Promise.all([repo.getWorld(), repo.listRuns(), readClipsManifest(config.outputDir, episodeId)]);
      const publication = runs.find((r) => r.episodeNumber === episode.episodeNumber)?.publication ?? null;
      const now = this.now();
      const data = await readDistribution(config.dataDir);
      const byId = new Map(data.entries.map((e) => [e.id, e]));
      const chapters = buildChaptersSafe(episode, world, config.publish.settings.chapters);
      const outDir = path.join(episodeOutputDir(config.outputDir, episode.id), "distribution");
      await mkdir(outDir, { recursive: true });
      const rel = (abs: string) => path.relative(config.outputDir, abs).split(path.sep).join("/");
      const touched: DistributionEntry[] = [];

      for (const src of assetsForEpisode(episode, clips)) {
        for (const [platformId, platform] of platformsFor(this.cfg, src.asset)) {
          const id = entryId(episode.id, platformId, src.asset);
          const prev = byId.get(id);
          // Zveřejněný výstup se už nemění (texty i soubor zůstávají, jak byly zveřejněny).
          if (prev?.status === "published") {
            touched.push(prev);
            continue;
          }
          const blockers = platformBlockers(src, platform);
          const texts = platformTexts({
            episode,
            world,
            platformId,
            platform,
            asset: src.asset,
            cta: this.cfg.cta,
            promo: this.cfg.promo,
            voteUrl: config.publish.settings.metadata.voteUrl,
            chapters,
          });
          const textAbs = path.join(outDir, `${platformId}-${src.asset}.txt`);
          await writeFile(textAbs, textsToFile(platform.label, src.asset, texts, src.file), "utf8");
          await writeFile(path.join(outDir, `${platformId}-${src.asset}.json`), `${JSON.stringify({ platform: platformId, asset: src.asset, file: src.file, ...texts }, null, 2)}\n`, "utf8");

          let entry: DistributionEntry = {
            id,
            episodeId: episode.id,
            episodeNumber: episode.episodeNumber,
            format: episodeFormat(episode),
            asset: src.asset,
            platform: platformId,
            aspect: src.aspect,
            file: src.file,
            durationSec: src.durationSec,
            ready: blockers.length === 0,
            blockers,
            status: prev?.status ?? "prepared",
            scheduledAt: prev?.scheduledAt ?? null,
            publishedAt: prev?.publishedAt ?? null,
            url: prev?.url ?? null,
            dryRun: prev?.dryRun ?? null,
            note: prev?.note ?? null,
            texts,
            textFile: rel(textAbs),
            createdAt: prev?.createdAt ?? now,
            updatedAt: now,
            history: prev?.history ?? [{ at: now, status: "prepared", note: blockers.length ? `Připraveno, ale chybí: ${blockers.join(" ")}` : "Výstup připraven." }],
          };
          // YouTube: hlavní díl zveřejněný publikační pipeline (krok 5) → stav v kalendáři.
          if (platformId === "youtube" && src.asset === "full_episode" && publication && entry.status !== "published") {
            entry = transition(entry, "published", now, publication.dryRun ? "Zveřejněno publikační pipeline v režimu DRY_RUN (jen účtenka)." : "Zveřejněno publikační pipeline.");
            entry = { ...entry, publishedAt: publication.at, url: publication.url, dryRun: publication.dryRun };
          }
          if (this.cfg.autoSchedule && entry.status === "prepared" && entry.ready) {
            const at = nextFreeSlot(this.cfg, platform, takenSlots([...byId.values()], platformId, id), now);
            if (at) entry = { ...transition(entry, "scheduled", now, `Automaticky naplánováno na ${formatLocal(this.cfg.timezone, at)}.`), scheduledAt: at };
          }
          byId.set(id, entry);
          touched.push(entry);
        }
      }
      const entries = [...byId.values()];
      await writeDistribution(config.dataDir, { version: 1, updatedAt: now, entries });
      await this.writeCalendarFiles(entries, episode.id);
      return touched;
    });
  }

  /** Naplánuje výstup (id záznamu, nebo všechny připravené výstupy dílu). Bez `at` = nejbližší volný slot. */
  schedule(idOrEpisode: string, opts: { at?: string; platform?: PlatformId } = {}): Promise<DistributionEntry[]> {
    return this.update(idOrEpisode, opts.platform, (e, all, now) => {
      if (e.status === "scheduled" && !opts.at) return e;
      if (!canTransition(e.status, "scheduled")) throw conflict(`${e.id}: stav „${STATUS_LABEL[e.status]}“ nejde naplánovat.`, "distribution_state");
      if (!e.ready) throw conflict(`${e.id}: výstup není připravený – ${e.blockers.join(" ")}`, "distribution_not_ready");
      const platform = this.cfg.platforms[e.platform]!;
      let at: string | null;
      if (opts.at) {
        const ms = Date.parse(opts.at);
        if (Number.isNaN(ms)) throw new AppError(`Neplatný čas „${opts.at}“ (ISO 8601, např. 2026-12-20T18:00:00+01:00).`, 400, "invalid_time");
        at = new Date(ms).toISOString();
      } else {
        at = nextFreeSlot(this.cfg, platform, takenSlots(all, e.platform, e.id), now);
        if (!at) throw conflict(`${e.id}: v příštích ${this.cfg.horizonDays} dnech není volný slot.`, "distribution_no_slot");
      }
      return { ...transition(e, "scheduled", now, `Naplánováno na ${formatLocal(this.cfg.timezone, at)}.`), scheduledAt: at };
    }, (e) => e.status === "prepared" && e.ready);
  }

  /** Zveřejněno: v režimu DRY_RUN jen záznam (žádné nahrání), naostro s URL od platformy. */
  publish(id: string, opts: { url?: string | null; note?: string } = {}): Promise<DistributionEntry[]> {
    const dryRun = this.ctx.config.publish.dryRun;
    return this.update(id, undefined, (e, _all, now) => {
      if (!canTransition(e.status, "published")) throw conflict(`${e.id}: stav „${STATUS_LABEL[e.status]}“ nejde zveřejnit.`, "distribution_state");
      if (!e.ready) throw conflict(`${e.id}: výstup není připravený – ${e.blockers.join(" ")}`, "distribution_not_ready");
      const note = opts.note ?? (dryRun ? "DRY_RUN – nic se nenahrálo, jen záznam do kalendáře." : "Zveřejněno.");
      return { ...transition(e, "published", now, note), publishedAt: now, url: opts.url ?? null, dryRun };
    });
  }

  /** Výstup se na platformu nepošle. */
  skip(id: string, opts: { note?: string } = {}): Promise<DistributionEntry[]> {
    return this.update(id, undefined, (e, _all, now) => {
      if (!canTransition(e.status, "skipped")) throw conflict(`${e.id}: stav „${STATUS_LABEL[e.status]}“ nejde vynechat.`, "distribution_state");
      return { ...transition(e, "skipped", now, opts.note ?? "Vynecháno."), scheduledAt: null };
    });
  }

  /** Zpět do „připraveno“ (zrušení termínu / obnovení vynechaného výstupu). */
  unschedule(id: string): Promise<DistributionEntry[]> {
    return this.update(id, undefined, (e, _all, now) => {
      if (!canTransition(e.status, "prepared")) throw conflict(`${e.id}: stav „${STATUS_LABEL[e.status]}“ nejde vrátit.`, "distribution_state");
      return { ...transition(e, "prepared", now, "Vráceno mezi připravené."), scheduledAt: null };
    });
  }

  /** Úprava záznamů pod zámkem: id záznamu, nebo id dílu (všechny jeho záznamy splňující `bulk`). */
  private update(
    idOrEpisode: string,
    platform: PlatformId | undefined,
    fn: (e: DistributionEntry, all: DistributionEntry[], now: string) => DistributionEntry,
    bulk: (e: DistributionEntry) => boolean = () => false,
  ): Promise<DistributionEntry[]> {
    return this.lock.run(async () => {
      const dataDir = this.ctx.config.dataDir;
      const data = await readDistribution(dataDir);
      const now = this.now();
      const exact = data.entries.filter((e) => e.id === idOrEpisode);
      const targets = exact.length
        ? exact
        : data.entries.filter((e) => e.episodeId === idOrEpisode && (!platform || e.platform === platform) && bulk(e));
      if (!targets.length) {
        if (data.entries.some((e) => e.episodeId === idOrEpisode)) throw conflict(`Díl ${idOrEpisode}: žádný výstup k této akci (zadej id záznamu, např. ${idOrEpisode}:tiktok:daily_short).`, "distribution_nothing");
        throw notFound(`Záznam kalendáře ${idOrEpisode} (nejdřív: distribution plan <episodeId>)`);
      }
      let entries = data.entries;
      const changed: DistributionEntry[] = [];
      for (const t of targets) {
        const next = fn(t, entries, now);
        entries = entries.map((e) => (e.id === t.id ? next : e));
        changed.push(next);
      }
      await writeDistribution(dataDir, { version: 1, updatedAt: now, entries });
      await this.writeCalendarFiles(entries, null);
      return changed;
    });
  }

  /** OUTPUT_DIR/distribution-calendar.md (+ episodes/<id>/distribution/index.json). */
  private async writeCalendarFiles(entries: DistributionEntry[], episodeId: string | null) {
    const out = this.ctx.config.outputDir;
    await mkdir(out, { recursive: true });
    await writeFile(path.join(out, "distribution-calendar.md"), formatCalendar(entries, this.cfg.timezone), "utf8");
    const ids = episodeId ? [episodeId] : [...new Set(entries.map((e) => e.episodeId))];
    for (const id of ids) {
      const dir = path.join(episodeOutputDir(out, id), "distribution");
      if (!existsSync(dir)) continue;
      const mine = sortEntries(entries.filter((e) => e.episodeId === id));
      await writeFile(path.join(dir, "index.json"), `${JSON.stringify(mine.map(({ texts: _t, history: _h, ...rest }) => rest), null, 2)}\n`, "utf8");
    }
  }
}

function transition(e: DistributionEntry, status: DistributionStatus, at: string, note: string): DistributionEntry {
  return { ...e, status, updatedAt: at, note, history: [...e.history, { at, status, note }] };
}

const takenSlots = (entries: DistributionEntry[], platform: PlatformId, exceptId: string) =>
  entries.filter((e) => e.platform === platform && e.id !== exceptId && e.status === "scheduled" && e.scheduledAt).map((e) => e.scheduledAt!);

function buildChaptersSafe(episode: EpisodeScript, world: Parameters<typeof buildChapters>[1], cfg: Parameters<typeof buildChapters>[2]): string[] {
  if (episodeFormat(episode) === "daily_short") return [];
  try {
    return buildChapters(episode, world, cfg).chapters.map((c) => `${c.timestamp} ${c.title}`);
  } catch {
    return [];
  }
}

const ASSET_LABEL: Record<DistributionAsset, string> = { full_episode: "hlavní díl", daily_short: "krátký díl", teaser: "upoutávka 9:16" };
export const assetLabel = (a: DistributionAsset) => ASSET_LABEL[a];

/** Přehled kalendáře jako Markdown (CLI, výstupní složka). */
export function formatCalendar(entries: DistributionEntry[], timezone: string): string {
  const sorted = sortEntries(entries);
  const when = (e: DistributionEntry) =>
    e.status === "scheduled" && e.scheduledAt ? formatLocal(timezone, e.scheduledAt) : e.status === "published" && e.publishedAt ? formatLocal(timezone, e.publishedAt) : "–";
  const lines = [
    "# Publikační kalendář",
    "",
    `Časy v pásmu ${timezone}. Stavy: připraveno → naplánováno → zveřejněno (nebo vynecháno).`,
    "",
    "| Kdy | Platforma | Díl | Výstup | Poměr | Stav | Poznámka |",
    "|---|---|---|---|---|---|---|",
    ...sorted.map(
      (e) =>
        `| ${when(e)} | ${e.platform} | ${e.episodeId} (${FORMAT_LABEL[e.format]}) | ${ASSET_LABEL[e.asset]} | ${e.aspect} | ${STATUS_LABEL[e.status]}${e.dryRun ? " (dry-run)" : ""}${e.ready ? "" : " ⚠"} | ${(e.ready ? (e.url ?? e.note ?? "") : e.blockers.join(" ")).replace(/\|/g, "/")} |`,
    ),
  ];
  return `${lines.join("\n")}\n`;
}
