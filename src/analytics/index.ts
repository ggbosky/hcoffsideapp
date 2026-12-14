import { existsSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { readLedger } from "../budget/ledger";
import { episodeFormat } from "../domain";
import { targetSecForFormat } from "../production-config";
import type { ServiceContext } from "../shared/context";
import { Mutex } from "../shared/mutex";
import { computeEpisodeMetrics, computeRoundMetrics, deriveInterventions } from "./collect";
import { buildAnalyticsReport, type AnalyticsReport } from "./report";
import { ANALYTICS_FILE, AnalyticsStoreSchema, type AnalyticsStoreData, type Intervention, type InterventionArea, type InterventionKind } from "./schema";

export * from "./schema";
export * from "./collect";
export * from "./report";

const INTERVENTIONS_LIMIT = 1000;
const empty = (): AnalyticsStoreData => ({ version: 1, updatedAt: null, rounds: [], episodes: [], interventions: [] });

export async function readAnalytics(dataDir: string): Promise<AnalyticsStoreData> {
  const file = path.join(dataDir, ANALYTICS_FILE);
  if (!existsSync(file)) return empty();
  const parsed = AnalyticsStoreSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
  if (!parsed.success) throw new Error(`Neplatná analytika ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

async function writeAnalytics(dataDir: string, data: AnalyticsStoreData): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = path.join(dataDir, ANALYTICS_FILE);
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  const trimmed = { ...data, interventions: data.interventions.slice(-INTERVENTIONS_LIMIT) };
  await writeFile(tmp, `${JSON.stringify(AnalyticsStoreSchema.parse(trimmed), null, 2)}\n`, "utf8");
  await rename(tmp, file);
}

export interface InterventionInput {
  kind: InterventionKind;
  area: InterventionArea;
  episodeId?: string | null;
  roundId?: string | null;
  by?: string | null;
  note?: string;
}

/**
 * Záznam a přehled metrik (krok 8). Zápisy do analytics.json serializuje vlastní zámek – nezávisle
 * na zámku aplikace, takže se dá volat odkudkoli (i z kroků, které běží mimo hlavní zámek).
 */
export class AnalyticsService {
  private readonly lock = new Mutex();
  constructor(private readonly ctx: ServiceContext) {}

  private get dataDir() {
    return this.ctx.config.dataDir;
  }

  /** Ruční zásah, který jinde zapsaný není (úprava tempa, návrat, ruční import, vynucený přepočet…). */
  logIntervention(input: InterventionInput): Promise<Intervention> {
    return this.lock.run(async () => {
      const data = await readAnalytics(this.dataDir);
      const at = this.ctx.clock().toISOString();
      const entry: Intervention = {
        id: `iv-${Date.parse(at).toString(36)}-${data.interventions.length + 1}`,
        at,
        kind: input.kind,
        area: input.area,
        episodeId: input.episodeId ?? null,
        roundId: input.roundId ?? null,
        by: input.by ?? null,
        note: input.note ?? "",
        derived: false,
      };
      await writeAnalytics(this.dataDir, { ...data, interventions: [...data.interventions, entry] });
      return entry;
    });
  }

  /**
   * Přepočítá metriky všech kol a dílů z aktuálních dat a uloží je. Záznamy, které v datech už nejsou
   * (návrat na zálohu, reset), zůstanou s `removedAt` – historie se neztratí.
   */
  refresh(): Promise<AnalyticsStoreData> {
    return this.lock.run(async () => {
      const { repo, config } = this.ctx;
      const now = this.ctx.clock().toISOString();
      const [data, rounds, episodes, runs, world] = await Promise.all([
        readAnalytics(this.dataDir),
        repo.listRounds(),
        repo.listEpisodes(),
        repo.listRuns(),
        repo.getWorld(),
      ]);
      const ledger = await readLedger(this.dataDir, config.production.costs.currency).catch(() => null);
      const sourceOf = new Map(episodes.filter((e) => e.nextRoundId).map((e) => [e.nextRoundId!, e.id]));
      const roundMetrics = rounds.map((r) => computeRoundMetrics(r, { sourceEpisodeId: sourceOf.get(r.id) ?? null, now }));
      const stored = data.interventions;
      const episodeMetrics = episodes.map((ep) => {
        const run = runs.find((r) => r.episodeNumber === ep.episodeNumber) ?? null;
        const interventions = [...stored.filter((i) => i.episodeId === ep.id), ...deriveInterventions(run, ep.id)];
        return computeEpisodeMetrics({
          episode: ep,
          run,
          basedOnRound: rounds.find((r) => r.id === ep.basedOn.roundId) ?? null,
          nextRound: ep.nextRoundId ? (rounds.find((r) => r.id === ep.nextRoundId) ?? null) : null,
          ledger,
          interventions,
          targetSec: targetSecForFormat(config.production, world, episodeFormat(ep)),
          now,
        });
      });
      const keepRemoved = <T extends { removedAt: string | null }>(old: T[], key: (x: T) => string, current: Set<string>) =>
        old.filter((x) => !current.has(key(x))).map((x) => ({ ...x, removedAt: x.removedAt ?? now }));
      const next: AnalyticsStoreData = {
        version: 1,
        updatedAt: now,
        rounds: [...roundMetrics, ...keepRemoved(data.rounds, (r) => r.roundId, new Set(rounds.map((r) => r.id)))],
        episodes: [...episodeMetrics, ...keepRemoved(data.episodes, (e) => e.episodeId, new Set(episodes.map((e) => e.id)))],
        interventions: stored,
      };
      await writeAnalytics(this.dataDir, next);
      return next;
    });
  }

  /** Přehled: přepočítá metriky a sestaví report (zapojení, volby, délky, zásahy, komunita). */
  async report(): Promise<AnalyticsReport> {
    const data = await this.refresh();
    const [runs, world] = await Promise.all([this.ctx.repo.listRuns(), this.ctx.repo.getWorld()]);
    const derived = runs.flatMap((r) => deriveInterventions(r, r.episodeId ?? `ep-${String(r.episodeNumber).padStart(3, "0")}`));
    return buildAnalyticsReport({
      rounds: data.rounds,
      episodes: data.episodes,
      interventions: [...data.interventions, ...derived].sort((a, b) => a.at.localeCompare(b.at)),
      community: world.community,
      now: this.ctx.clock().toISOString(),
    });
  }
}
