import { createTTSProvider, type TTSProvider } from "./audio";
import { loadConfig, type AppConfig } from "./config";
import type { Character, EpisodeScript, RoundEvaluation, Voter, VotingRound, WorldState } from "./domain";
import { recordInteraction, type InteractionInput } from "./economy";
import { formatTime } from "./audio";
import { acquireRunLock, isStepDone, runPipeline, RunStore, type RunOptions, type RunReport, type PipelineView } from "./automation";
import type { PipelineStep, Publication } from "./domain";
import { generateEpisodeAudio } from "./pipeline/audio-pipeline";
import { closeExpiredRound, closeRoundAndGenerateEpisode, type EpisodeCloseResult } from "./pipeline/episode-pipeline";
import { prepareEpisodePackage, publishEpisodePackage } from "./pipeline/publish-pipeline";
import {
  buildPackageContent,
  createEpisodePublisher,
  readPublicationPackage,
  packageFingerprint,
  type EpisodePublisher,
  type PublicationPackage,
} from "./publisher";
import { generateEpisodeVideo, planEpisodeVisuals } from "./pipeline/video-pipeline";
import { checkEpisodePacing, fixEpisodePacing, readPacingReport, type PacingFixResult } from "./pipeline/pacing-pipeline";
import { clipTimingFor, generateEpisodeClips, planEpisodeClips, readEpisodeClips } from "./pipeline/clips-pipeline";
import { buildReportForEpisode, generateEpisodeReport } from "./pipeline/report-pipeline";
import { IngestionBatchSchema, ingestBatch, ManualBatchProvider, WebhookOrFileProvider, type IngestionBatchInput, type IngestionResult, type ManualEntry, type VotesIngestionProvider } from "./ingestion";
import type { PacingReport } from "./pacing";
import type { ClipsManifest, ClipPlan } from "./clips";
import type { EpisodeReport } from "./reporting";
import { createVideoRenderer, type VideoRenderer } from "./renderer";
import { createScriptGenerator, TemplateScriptGenerator, type ScriptGenerator } from "./script-generator";
import { Mutex } from "./shared/mutex";
import { systemClock, type Clock, type ServiceContext } from "./shared/context";
import { AppError, conflict, notFound } from "./shared/errors";
import { JsonFileRepository } from "./storage/json-file-repository";
import type { Repository } from "./storage/repository";
import { castVote, openRound, previewRound, tallyVotes, type CastVoteInput, type NextRoundProposal } from "./voting";
import { createVisualAssetProvider, type VisualAssetProvider } from "./visual";
import { nextMilestone } from "./world-state";

export interface AppOptions {
  config?: AppConfig;
  repo?: Repository;
  clock?: Clock;
  generator?: ScriptGenerator;
  /** Publisher (adaptér cílové platformy). Výchozí podle DRY_RUN: DryRunPublisher / YouTubePublisher. */
  publisher?: (opts: { forceDryRun?: boolean }) => EpisodePublisher;
  tts?: TTSProvider;
  /** Vizuální knihovna – továrna, nový provider pro každý render. */
  assets?: () => VisualAssetProvider;
  renderer?: VideoRenderer;
}

export interface StateSnapshot {
  world: WorldState;
  characters: Character[];
  activeRound: (VotingRound & { liveTally: ReturnType<typeof tallyVotes> }) | null;
  /** Průběžný náhled vyhodnocení aktivního kola („kdyby se uzavřelo teď“). */
  preview: RoundEvaluation | null;
  /** Externí zdroje hlasů a interakcí (config/production.json › ingestion) – pro formulář v UI. */
  ingestion: { sources: { id: string; label: string; kind: string; multiplier: number; voteWeight: number; maxPointsPerRound: number | null }[]; webhook: boolean };
  /** Typy interakcí a jejich body (z config/economy.json) – pro UI. */
  interactions: { type: string; label: string; points: number; limit: { scope: string; max: number } }[];
  nextMilestone: WorldState["milestones"][number] | null;
  episodes: Pick<EpisodeScript, "id" | "episodeNumber" | "title" | "logline" | "generatedBy" | "production" | "audio" | "video" | "pacing" | "estimatedDurationSec">[];
  topVoters: Voter[];
  generator: { mode: ScriptGenerator["mode"]; model: string | null };
  tts: { provider: string; silent: boolean };
  video: { renderer: string; ok: boolean; detail: string; images: string; previewSeconds: number };
  pipeline: PipelineStatus;
}

/** Stav automatizace a publikace – CLI `pipeline`, GET /api/pipeline, dashboard. */
export interface PipelineStatus {
  mode: "dry-run" | "live";
  publisher: { name: string; ok: boolean; detail: string; missing: string[] };
  requireApproval: boolean;
  maxAttempts: number;
  autoRunSec: number;
  runs: PipelineView[];
}

/** Publikační balíček dílu: hotový (ze souborů) nebo náhled spočítaný z dat (bez videa). */
export interface PackageInfo {
  episodeId: string;
  prepared: boolean;
  /** Hotový balíček odpovídá aktuálnímu stavu dílu. */
  fresh: boolean;
  package: PublicationPackage | null;
  preview: ReturnType<typeof buildPackageContent> | null;
}

type Trigger = { trigger?: string };

/**
 * Fasáda aplikace (composition root): skládá úložiště, služby a integrace.
 * Server i CLI používají jen tuto třídu. Zápisové operace jsou serializované zámkem.
 */
export class SeriesApp {
  readonly config: AppConfig;
  readonly ctx: ServiceContext;
  readonly generator: ScriptGenerator;
  readonly tts: TTSProvider;
  readonly renderer: VideoRenderer;
  private readonly assets: () => VisualAssetProvider;
  /** Záznamy běhů pipeline (stav dílu, pokusy, chyby, schválení, publikace). */
  readonly runs: RunStore;
  private readonly publisherFactory: (opts: { forceDryRun?: boolean }) => EpisodePublisher;
  private readonly lock = new Mutex();
  /** Díly, pro které právě běží namlouvání (ochrana proti dvojímu spuštění). */
  private readonly audioJobs = new Set<string>();
  /** Díly, pro které právě běží render videa. */
  private readonly videoJobs = new Set<string>();
  /** Díly, pro které právě běží příprava balíčku nebo publikace. */
  private readonly publishJobs = new Set<string>();

  constructor(opts: AppOptions = {}) {
    this.config = opts.config ?? loadConfig();
    this.ctx = {
      config: this.config,
      repo: opts.repo ?? new JsonFileRepository(this.config.dataDir, this.config.seedDir),
      clock: opts.clock ?? systemClock,
    };
    this.generator = opts.generator ?? createScriptGenerator(this.config);
    this.publisherFactory = opts.publisher ?? ((o) => createEpisodePublisher(this.config, o));
    this.runs = new RunStore(this.ctx, (fn) => this.lock.run(fn), () => ({ dryRun: this.config.publish.dryRun, settings: this.config.publish.settings }));
    this.tts = opts.tts ?? createTTSProvider(this.config);
    this.renderer = opts.renderer ?? createVideoRenderer(this.config);
    this.assets = opts.assets ?? (() => createVisualAssetProvider(this.config));
  }

  async init(): Promise<void> {
    const { seeded } = await this.ctx.repo.init();
    if (seeded) await this.reanchorSeedRound();
  }

  /** Seed kolo má v datech pevné datum – po naplnění ho posuneme na „teď + délka kola“. */
  private async reanchorSeedRound(): Promise<void> {
    const world = await this.ctx.repo.getWorld();
    const round = world.activeRoundId ? await this.ctx.repo.getRound(world.activeRoundId) : null;
    if (!round || round.status !== "open") return;
    const now = this.ctx.clock();
    const closesAt = new Date(now.getTime() + this.config.economy.round.durationHours * 3_600_000).toISOString();
    await this.ctx.repo.commit({ rounds: [{ ...round, openedAt: now.toISOString(), closesAt }] });
  }

  async snapshot(): Promise<StateSnapshot> {
    const { repo } = this.ctx;
    const [world, characters, episodes, voters, render, pipeline] = await Promise.all([
      repo.getWorld(),
      repo.getCharacters(),
      repo.listEpisodes(),
      repo.getVoters(),
      this.renderer.check(),
      this.pipelineStatus(),
    ]);
    const active = world.activeRoundId ? await repo.getRound(world.activeRoundId) : null;
    return {
      world,
      characters,
      activeRound: active ? { ...active, liveTally: tallyVotes(active) } : null,
      preview: active?.status === "open" ? await previewRound(this.ctx, active.id) : null,
      ingestion: {
        sources: Object.entries(this.config.production.ingestion.sources).map(([id, r]) => ({
          id,
          label: r.label,
          kind: r.kind,
          multiplier: r.multiplier,
          voteWeight: r.voteWeight,
          maxPointsPerRound: r.maxPointsPerRound,
        })),
        webhook: Boolean(this.config.ingest.webhookToken),
      },
      interactions: Object.entries(this.config.economy.interactions).map(([type, r]) => ({ type, ...r })),
      nextMilestone: nextMilestone(world),
      episodes: episodes.map(({ id, episodeNumber, title, logline, generatedBy, production, audio, video, pacing, estimatedDurationSec }) => ({
        id,
        episodeNumber,
        title,
        logline,
        generatedBy,
        production,
        audio,
        video,
        pacing: pacing ?? null,
        estimatedDurationSec,
      })),
      topVoters: [...voters].sort((a, b) => b.points - a.points).slice(0, 10),
      generator: {
        mode: this.generator.mode,
        model: this.generator.mode === "claude" ? this.config.claude.model : null,
      },
      tts: { provider: this.tts.name, silent: this.tts.silent },
      video: {
        renderer: this.renderer.name,
        ok: render.ok,
        detail: render.detail,
        images: this.assets().name,
        previewSeconds: this.config.visual.preview.seconds,
      },
      pipeline,
    };
  }

  // ── čtení ──
  listRounds() {
    return this.ctx.repo.listRounds();
  }
  async getRound(id: string) {
    const round = await this.ctx.repo.getRound(id);
    if (!round) throw notFound(`Hlasovací kolo ${id}`);
    return { ...round, liveTally: tallyVotes(round) };
  }
  listEpisodes() {
    return this.ctx.repo.listEpisodes();
  }
  async getEpisode(id: string) {
    const ep = await this.ctx.repo.getEpisode(id);
    if (!ep) throw notFound(`Díl ${id}`);
    return ep;
  }
  getCharacters() {
    return this.ctx.repo.getCharacters();
  }
  async getVoter(id: string) {
    const voter = (await this.ctx.repo.getVoters()).find((v) => v.id === id);
    if (!voter) throw notFound(`Hlasující ${id}`);
    return voter;
  }

  // ── zápisy (serializované) ──
  castVote(roundId: string, input: CastVoteInput) {
    return this.lock.run(() => castVote(this.ctx, roundId, input));
  }
  recordInteraction(roundId: string, input: InteractionInput) {
    return this.lock.run(() => recordInteraction(this.ctx, roundId, input));
  }
  previewRound(roundId: string) {
    return previewRound(this.ctx, roundId);
  }
  openRound(input: NextRoundProposal) {
    return this.lock.run(() => openRound(this.ctx, input));
  }
  /** „Uzavřít kolo a vygenerovat další díl“ (bez roundId = aktivní kolo). Zapisuje stav běhu dílu. */
  async closeRoundAndGenerate(opts: { roundId?: string } & Trigger = {}): Promise<EpisodeCloseResult> {
    const round = await this.roundToClose(opts.roundId);
    // Neexistující / už uzavřené kolo: srozumitelná chyba bez zápisu do běhu dílu
    if (!round || round.status !== "open") return this.lock.run(() => closeRoundAndGenerateEpisode(this.ctx, this.pipelineDeps(), opts));
    return this.trackClose(round.forEpisode, opts.trigger, () => this.lock.run(() => closeRoundAndGenerateEpisode(this.ctx, this.pipelineDeps(), { roundId: round.id })));
  }
  /** Uzavře aktivní kolo, pokud mu vypršel čas. Volá ho plánovač serveru / `cli tick` / run-pipeline. */
  async closeExpiredRound(opts: Trigger = {}): Promise<EpisodeCloseResult | null> {
    const round = await this.roundToClose();
    if (!round || round.status !== "open" || this.ctx.clock().toISOString() < round.closesAt) return null;
    return this.trackClose(round.forEpisode, opts.trigger, () => this.lock.run(() => closeExpiredRound(this.ctx, this.pipelineDeps())));
  }
  private async roundToClose(roundId?: string) {
    const id = roundId ?? (await this.ctx.repo.getWorld()).activeRoundId;
    return id ? this.ctx.repo.getRound(id) : null;
  }
  /** Uzavření kola a scénář jsou jedna transakce: buď obojí hotové, nebo selže krok „Scénář“. */
  private async trackClose<T extends EpisodeCloseResult | null>(n: number, trigger: string | undefined, fn: () => Promise<T>): Promise<T> {
    const t = trigger ?? "manual";
    await this.runs.started(n, "script", t, "Uzavření kola a generování scénáře");
    let result: T;
    try {
      result = await fn();
    } catch (err) {
      await this.runs.failed(n, "script", t, err).catch(() => undefined);
      throw err;
    }
    const closed = result ? `Kolo ${result.closedRound.id} uzavřeno` : "Kolo už uzavřel jiný běh";
    await this.runs.succeeded(n, "close_voting", t, closed);
    await this.runs.succeeded(n, "script", t, result ? `„${result.episode.title}“ (${result.episode.generatedBy.mode})` : closed);
    return result;
  }
  private pipelineDeps() {
    const fallback = this.config.fallbackOnError && this.generator.mode !== "template" ? new TemplateScriptGenerator() : null;
    return { generator: this.generator, fallback };
  }

  /**
   * Zapíše průběh kroku do běhu dílu: started → done / failed (s důvodem).
   * Volat MIMO zámek aplikace – zápisy RunStore zámek používají.
   */
  private async track<T>(episodeId: string, step: PipelineStep, trigger: string | undefined, fn: () => Promise<T>, note: (r: T) => string): Promise<T> {
    const n = await this.episodeNumberOf(episodeId);
    const t = trigger ?? "manual";
    await this.runs.started(n, step, t);
    let result: T;
    try {
      result = await fn();
    } catch (err) {
      await this.runs.failed(n, step, t, err).catch(() => undefined);
      throw err;
    }
    await this.runs.succeeded(n, step, t, note(result));
    return result;
  }

  async episodeNumberOf(episodeId: string): Promise<number> {
    const ep = await this.ctx.repo.getEpisode(episodeId);
    if (ep) return ep.episodeNumber;
    const m = /^ep-(\d+)$/.exec(episodeId);
    if (m) return Number(m[1]);
    throw notFound(`Díl ${episodeId}`);
  }

  /**
   * „Vygenerovat audio pro epizodu“. Namlouvání běží mimo zámek (trvá dlouho),
   * uložení výsledku pod zámkem.
   */
  async generateEpisodeAudio(episodeId: string, opts: { onProgress?: (done: number, total: number) => void } & Trigger = {}) {
    if (this.audioJobs.has(episodeId)) throw conflict(`Audio pro ${episodeId} se už generuje.`, "audio_in_progress");
    this.audioJobs.add(episodeId);
    try {
      return await this.track(
        episodeId,
        "audio",
        opts.trigger,
        () => generateEpisodeAudio(this.ctx, this.tts, episodeId, { onProgress: opts.onProgress, runExclusive: (fn) => this.lock.run(fn) }),
        (ep) => `${ep.audio?.lines ?? 0} replik, ${formatTime(ep.audio?.totalDurationSeconds ?? 0)} (${ep.audio?.provider ?? "?"})`,
      );
    } finally {
      this.audioJobs.delete(episodeId);
    }
  }
  /** Vizuální plán dílu (co je kdy vidět) – bez renderu. */
  planEpisodeVisuals(episodeId: string) {
    return planEpisodeVisuals(this.ctx, episodeId);
  }
  /**
   * „Vygenerovat vizuály a vyrenderovat video“ (preview = rychlý náhled). Render běží mimo zámek,
   * uložení výsledku pod zámkem. Chybí-li audio, nejdřív se vygeneruje. Celý render se zapisuje do běhu dílu.
   */
  async renderEpisodeVideo(
    episodeId: string,
    opts: { preview?: boolean; seconds?: number; from?: number; onProgress?: (fraction: number, stage: string) => void } & Trigger = {},
  ) {
    if (this.videoJobs.has(episodeId)) throw conflict(`Video pro ${episodeId} se už renderuje.`, "video_in_progress");
    this.videoJobs.add(episodeId);
    try {
      const episode = await this.getEpisode(episodeId);
      if (!episode.audio) await this.generateEpisodeAudio(episodeId, { trigger: opts.trigger });
      const render = () =>
        generateEpisodeVideo(this.ctx, { assets: this.assets, renderer: this.renderer }, episodeId, { ...opts, runExclusive: (fn) => this.lock.run(fn) });
      if (opts.preview) return await render();
      return await this.track(episodeId, "video", opts.trigger, render, (ep) => {
        const v = ep.video?.full;
        return v ? `${v.width}×${v.height}, ${formatTime(v.durationSeconds)}` : "video hotové";
      });
    } finally {
      this.videoJobs.delete(episodeId);
    }
  }

  // ── publikace (krok 5) ──

  /** Publisher podle režimu (DRY_RUN) – `forceDryRun` vynutí DryRunPublisher i v živém režimu. */
  publisher(opts: { forceDryRun?: boolean } = {}): EpisodePublisher {
    return this.publisherFactory(opts);
  }

  /** Připraví publikační balíček (metadata, kapitoly, klipy, náhled, report kvality). Nic nenahrává. */
  async preparePublication(episodeId: string, opts: Trigger = {}): Promise<PublicationPackage> {
    return this.publishJob(episodeId, () =>
      this.track(
        episodeId,
        "package",
        opts.trigger,
        () => prepareEpisodePackage(this.ctx, episodeId, { runExclusive: (fn) => this.lock.run(fn) }),
        (pkg) => `${pkg.chapters.chapters.length} kapitol, ${pkg.clips.length} klipů, kvalita ${pkg.quality.status}`,
      ).then(async (pkg) => {
        await this.writeReportQuietly(episodeId);
        return pkg;
      }),
    );
  }

  /** Hotový balíček, nebo náhled metadat/kapitol/klipů spočítaný z dat (funguje i bez videa). */
  async getPublicationPackage(episodeId: string): Promise<PackageInfo> {
    const episode = await this.getEpisode(episodeId);
    const settings = this.config.publish.settings;
    const pkg = await readPublicationPackage(this.config.outputDir, episodeId);
    const fresh = Boolean(pkg && pkg.fingerprint === packageFingerprint(episode, settings));
    if (pkg) return { episodeId, prepared: true, fresh, package: pkg, preview: null };
    const [world, characters, round] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters(), this.ctx.repo.getRound(episode.basedOn.roundId)]);
    return { episodeId, prepared: false, fresh: false, package: null, preview: buildPackageContent({ episode, world, characters, round, settings, clipTiming: clipTimingFor(this.config) }) };
  }

  /** Schválení aktuálního balíčku k publikaci (člověkem). */
  async approveEpisode(episodeId: string, opts: { by?: string; note?: string | null } & Trigger = {}): Promise<PipelineView> {
    return this.runs.decide(await this.episodeNumberOf(episodeId), "approved", opts.by?.trim() || "editor", opts.note?.trim() || null, opts.trigger ?? "manual");
  }
  /** Zamítnutí balíčku – díl zůstane čekat; po úpravě (nový balíček) se schvaluje znovu. */
  async rejectEpisode(episodeId: string, opts: { by?: string; note?: string | null } & Trigger = {}): Promise<PipelineView> {
    return this.runs.decide(await this.episodeNumberOf(episodeId), "rejected", opts.by?.trim() || "editor", opts.note?.trim() || null, opts.trigger ?? "manual");
  }

  /**
   * Publikace přes adaptér. DRY_RUN=true (výchozí) → DryRunPublisher uloží účtenku, nic nenahraje.
   * Živá publikace: DRY_RUN=false + schválení + kontrola kvality + přihlašovací údaje.
   */
  async publishEpisode(episodeId: string, opts: { forceDryRun?: boolean } & Trigger = {}): Promise<{ publication: Publication; view: PipelineView }> {
    const publisher = this.publisher({ forceDryRun: opts.forceDryRun });
    const n = await this.episodeNumberOf(episodeId);
    const t = opts.trigger ?? "manual";
    return this.publishJob(episodeId, async () => {
      const f = await this.runs.facts(n);
      if (!f.episode) throw notFound(`Díl ${episodeId}`);
      if (f.run?.publication && !f.run.publication.dryRun) {
        throw conflict(`Díl ${episodeId} už je zveřejněný (${f.run.publication.url ?? f.run.publication.externalId}). Nové nahrání by vytvořilo duplicitní video.`, "already_published");
      }
      // Nesplněné předpoklady nejsou selhání kroku – jen odmítnutí (stav běhu se nemění).
      if (!isStepDone("package", f)) {
        throw conflict(`Díl ${episodeId} nemá aktuální publikační balíček – nejdřív ho připrav (npm run cli -- package ${episodeId}).`, "package_stale");
      }
      if (!isStepDone("approval", f)) {
        throw new AppError(`Díl ${episodeId} čeká na schválení (npm run cli -- approve ${episodeId}).`, 409, "approval_required");
      }
      await this.runs.started(n, "publish", t, `${publisher.name}${publisher.dryRun ? " (dry-run)" : ""}`);
      try {
        const { publication } = await publishEpisodePackage(this.ctx, publisher, episodeId, {
          approved: isStepDone("approval", f),
          currentFingerprint: f.currentFingerprint!,
          runExclusive: (fn) => this.lock.run(fn),
        });
        const view = await this.runs.recordPublication(n, publication, t);
        await this.writeReportQuietly(episodeId);
        return { publication, view };
      } catch (err) {
        await this.runs.failed(n, "publish", t, err).catch(() => undefined);
        throw err;
      }
    });
  }

  private async publishJob<T>(episodeId: string, fn: () => Promise<T>): Promise<T> {
    if (this.publishJobs.has(episodeId)) throw conflict(`Pro ${episodeId} už běží příprava balíčku nebo publikace.`, "publish_in_progress");
    this.publishJobs.add(episodeId);
    try {
      return await fn();
    } finally {
      this.publishJobs.delete(episodeId);
    }
  }

  // ── krok 6: tempo, klipy, import hlasů, přehled ──

  /** Kontrola tempa a délky (odhad ze scénáře, po namluvení z audia) – zapíše pacing-report.json/.md. */
  checkPacing(episodeId: string): Promise<PacingReport> {
    return checkEpisodePacing(this.ctx, episodeId);
  }
  /** Poslední uložený report tempa (bez nového výpočtu). */
  readPacingReport(episodeId: string): Promise<PacingReport | null> {
    return readPacingReport(this.config.outputDir, episodeId);
  }

  /**
   * Automatické dělení dlouhých replik a záběrů. Pokud díl už měl audio/video, zahodí je
   * (nová časová osa) – další běh pipeline je vytvoří znovu. Zveřejněný díl se neupravuje.
   */
  async fixPacing(episodeId: string): Promise<PacingFixResult> {
    if (this.audioJobs.has(episodeId) || this.videoJobs.has(episodeId) || this.publishJobs.has(episodeId)) {
      throw conflict(`Pro ${episodeId} právě běží produkce – úprava tempa počká.`, "production_in_progress");
    }
    const n = await this.episodeNumberOf(episodeId);
    const run = await this.runs.get(n);
    if (run?.publication && !run.publication.dryRun) throw conflict(`Díl ${episodeId} je už zveřejněný – tempo se nemění.`, "already_published");
    return fixEpisodePacing(this.ctx, episodeId, (fn) => this.lock.run(fn));
  }

  /** Výběr krátkých klipů (bez souborů) – funguje i bez videa (odhad časů). */
  planClips(episodeId: string): Promise<ClipPlan> {
    return planEpisodeClips(this.ctx, episodeId);
  }
  /** Vyřízne klipy z episode.mp4 (16:9 + 9:16, titulky, popisky) do OUTPUT_DIR/episodes/<id>/clips/. */
  async generateClips(episodeId: string, opts: { force?: boolean } = {}): Promise<ClipsManifest> {
    return this.publishJob(episodeId, () => generateEpisodeClips(this.ctx, episodeId, opts));
  }
  readClips(episodeId: string): Promise<ClipsManifest | null> {
    return readEpisodeClips(this.ctx, episodeId);
  }

  /** Započte jednu dávku hlasů/interakcí (webhook, API) do aktivního nebo zadaného kola. */
  ingestBatch(batch: IngestionBatchInput, provider = "api"): Promise<IngestionResult> {
    const parsed = IngestionBatchSchema.parse(batch);
    return this.lock.run(() => ingestBatch(this.ctx, parsed, provider));
  }
  /** Načte dávky z provideru (soubor, URL, webhook, ruční zadání) mimo zámek a započte je pod zámkem. */
  async ingest(provider: VotesIngestionProvider): Promise<IngestionResult[]> {
    const batches = await provider.collect();
    const results: IngestionResult[] = [];
    const name = provider.kind === "manual" ? "manual" : provider.name;
    for (const b of batches) results.push(await this.lock.run(() => ingestBatch(this.ctx, b, name)));
    return results;
  }
  /** Webhook / API: libovolný podporovaný formát (dávka, seznam událostí, plochý export). */
  ingestPayload(payload: unknown, defaults: { source?: string; roundId?: string } = {}): Promise<IngestionResult[]> {
    return this.ingest(WebhookOrFileProvider.fromPayload(payload, defaults));
  }
  /** Ruční zadání souhrnných čísel za kolo (formulář v dashboardu, CLI ingest-manual). */
  async ingestManual(entry: ManualEntry): Promise<IngestionResult> {
    const provider = new ManualBatchProvider(() => this.ctx.clock().toISOString()).add(entry);
    const [result] = await this.ingest(provider);
    return result!;
  }

  /** Přehled dílu: náklady, časy kroků, hlasování, milníky, tempo, klipy (bez zápisu). */
  episodeReport(episodeId: string): Promise<EpisodeReport> {
    return buildReportForEpisode(this.ctx, episodeId, { ttsProvider: this.tts.name });
  }
  /** Sestaví a uloží report (episodes/<id>/report.json + report.md). */
  writeEpisodeReport(episodeId: string): Promise<{ report: EpisodeReport; path: string }> {
    return generateEpisodeReport(this.ctx, episodeId, { ttsProvider: this.tts.name });
  }
  private async writeReportQuietly(episodeId: string): Promise<void> {
    try {
      await this.writeEpisodeReport(episodeId);
    } catch (err) {
      console.warn(`Report dílu ${episodeId} se nepodařilo uložit: ${(err as Error).message}`);
    }
  }

  // ── automatizace ──

  async pipelineStatus(): Promise<PipelineStatus> {
    const publisher = this.publisher();
    const [check, runs] = await Promise.all([publisher.check(), this.runs.list()]);
    const s = this.config.publish.settings.pipeline;
    return {
      mode: this.config.publish.dryRun ? "dry-run" : "live",
      publisher: { name: publisher.name, ok: check.ok, detail: check.detail, missing: check.missing },
      requireApproval: s.requireApproval,
      maxAttempts: s.maxAttempts,
      autoRunSec: this.config.automation.autoRunSec,
      runs,
    };
  }
  pipelineView(episodeId: string) {
    return this.episodeNumberOf(episodeId).then((n) => this.runs.view(n));
  }

  /**
   * `run-pipeline`: posune díly tak daleko, jak to jde bez člověka (hotové kroky přeskočí,
   * selhaný zopakuje, u schválení se zastaví). Mezi procesy chráněno souborovým zámkem.
   */
  async runPipeline(opts: Partial<RunOptions> = {}): Promise<RunReport> {
    const trigger = opts.trigger ?? this.config.automation.trigger ?? "manual";
    const settings = this.config.publish.settings.pipeline;
    const lock = await acquireRunLock(this.config.dataDir, { staleMinutes: settings.lockStaleMinutes, trigger });
    try {
      return await runPipeline(
        {
          store: this.runs,
          dryRun: this.config.publish.dryRun,
          maxAttempts: settings.maxAttempts,
          episodeNumberOf: (id) => this.episodeNumberOf(id),
          closeRound: async ({ onlyExpired, trigger: t }) => {
            const world = await this.ctx.repo.getWorld();
            if (!world.activeRoundId) return null;
            const r = onlyExpired ? await this.closeExpiredRound({ trigger: t }) : await this.closeRoundAndGenerate({ trigger: t });
            return r ? { roundId: r.closedRound.id, episodeId: r.episode.id, episodeNumber: r.episode.episodeNumber } : null;
          },
          run: async (step, id, t) => {
            switch (step) {
              case "audio": {
                const ep = await this.generateEpisodeAudio(id, { trigger: t });
                return `${ep.audio?.lines ?? 0} replik, ${formatTime(ep.audio?.totalDurationSeconds ?? 0)}`;
              }
              case "video": {
                const v = (await this.renderEpisodeVideo(id, { trigger: t })).video?.full;
                return v ? `${v.path} (${formatTime(v.durationSeconds)})` : "video hotové";
              }
              case "package": {
                const pkg = await this.preparePublication(id, { trigger: t });
                return `${pkg.files.dir} – ${pkg.chapters.chapters.length} kapitol, ${pkg.clips.length} klipů, kvalita ${pkg.quality.status}`;
              }
              case "publish": {
                const { publication } = await this.publishEpisode(id, { trigger: t });
                return publication.url ?? publication.receiptPath ?? publication.note ?? "zveřejněno";
              }
            }
          },
        },
        { ...opts, trigger },
      );
    } finally {
      await lock.release();
    }
  }

  /**
   * Zopakuje selhaný krok (bez limitu automatických pokusů) a pokračuje dál.
   * Hotové části zůstávají – nic se zbytečně nepřegeneruje.
   */
  async retryEpisode(episodeId?: string, opts: Trigger = {}): Promise<RunReport> {
    const trigger = opts.trigger ?? "manual";
    let id = episodeId;
    if (!id) {
      const failed = (await this.runs.list()).find((v) => v.stage === "failed");
      if (!failed) throw conflict("Žádný díl nemá selhaný krok.", "nothing_to_retry");
      id = failed.episodeId ?? `ep-${String(failed.episodeNumber).padStart(3, "0")}`;
    }
    const view = await this.runs.view(await this.episodeNumberOf(id));
    if (view.failure && (view.failure.step === "script" || view.failure.step === "close_voting")) {
      return this.runPipeline({ closeNow: true, retry: true, trigger });
    }
    return this.runPipeline({ episodeId: id, retry: true, trigger });
  }

  /** Celá produkce jednoho dílu (zkratka pro run-pipeline <id>): audio → video → balíček → (schválení) → publikace. */
  produceEpisode(episodeId: string, opts: Trigger = {}) {
    return this.runPipeline({ episodeId, trigger: opts.trigger ?? "manual" });
  }
  reset() {
    return this.lock.run(async () => {
      await this.ctx.repo.reset();
      await this.reanchorSeedRound();
    });
  }

  /** Vývojový pomocník: odevzdá `count` náhodných hlasů od fiktivních fanoušků. */
  async simulateVotes(roundId: string, count = 10) {
    const round = await this.getRound(roundId);
    const maxBoost = Math.min(3, round.rules.maxBoostPerVote);
    for (let i = 0; i < count; i++) {
      const option = round.options[Math.floor(Math.random() * round.options.length)]!;
      await this.castVote(roundId, {
        voterId: `fan-${Math.random().toString(36).slice(2, 8)}`,
        sessionId: `sim-${Math.random().toString(36).slice(2, 14)}`,
        optionId: option.id,
        boost: Math.floor(Math.random() * (maxBoost + 1)),
      });
    }
    return this.getRound(roundId);
  }
}
