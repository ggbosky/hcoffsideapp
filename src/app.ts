import {
  AlignmentError,
  buildVoiceoverDocx,
  createTTSProvider,
  estimateEpisodeSpeech,
  importRecording,
  installPiper,
  MAX_RECORDING_BYTES,
  MockTTSProvider,
  piperStatus,
  planRecordedTimeline,
  readRecordingMeta,
  realignRecording,
  RecordedProvider,
  scriptMismatch,
  speechUnits,
  voiceoverFileName,
  writeRecordingMeta,
  type AudioConfig,
  type PiperStatus,
  type RecordingMeta,
  type TTSProvider,
} from "./audio";
import { findFfmpeg } from "./renderer/ffmpeg";
import { AudioManifestSchema } from "./audio/manifest";
import { actualImages, actualLlm, actualTts, BudgetKeeper, estimateImages, estimateLlm, estimateTts, type BudgetDecision, type BudgetStatus } from "./budget";
import { claimDirectory } from "./environment";
import { DistributionService, formatCalendar, type DistributionEntry, type DistributionFilter, type DistributionView, type PlatformId } from "./distribution";
import { AnalyticsService, formatAnalyticsReport, type AnalyticsReport, type InterventionInput } from "./analytics";
import {
  buildCommunityBriefs,
  closeCommunityPoll,
  createCommunityEvent,
  eventsForEpisode,
  moderateCommunityEvent,
  refreshCommunity,
  shiftCommunityTimes,
  suggestPollOption,
  voteCommunityPoll,
  type CommunityBrief,
  type CommunityCtx,
  type CreateEventInput,
} from "./community-events";
import { pickFromLibrary, type LibraryPick } from "./story-library";
import type { CommunityEvent, CommunityState } from "./domain";
import { gateTargetSec, runPackageGate, runVideoGate, writeGateReport } from "./quality-gate";
import { diffStates, rollbackToSnapshot, SnapshotStore, takeSnapshot, type RollbackResult, type SnapshotDiff, type SnapshotManifest, type SnapshotReason } from "./snapshots";
import { episodeId as episodeIdFor } from "./script-generator/assemble";
import type { QualityGateResult } from "./domain";
import { loadConfig, type AppConfig } from "./config";
import type { Character, EpisodeScript, RoundEvaluation, Voter, VotingRound, WorldState } from "./domain";
import { recordInteraction, type InteractionInput } from "./economy";
import { formatTime } from "./audio";
import { acquireRunLock, isStepDone, runPipeline, RunStore, type RunOptions, type RunReport, type PipelineView } from "./automation";
import type { PipelineStep, Publication } from "./domain";
import { episodeFormat, type AspectRatio, type EpisodeFormat } from "./domain";
import { defaultFormatFor, lengthRangeFor, pacingFor } from "./production-config";
import { generateEpisodeAudio } from "./pipeline/audio-pipeline";
import { closeExpiredRound, closeRoundAndGenerateEpisode, formatChoices, type EpisodeCloseResult } from "./pipeline/episode-pipeline";
import { prepareEpisodePackage, publishEpisodePackage } from "./pipeline/publish-pipeline";
import {
  buildPackageContent,
  createEpisodePublisher,
  readPublicationPackage,
  packageFingerprint,
  type EpisodePublisher,
  type PublicationPackage,
} from "./publisher";
import { generateEpisodeVideo, mainAspectOf, planEpisodeVisuals } from "./pipeline/video-pipeline";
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
import { createVisualAssetProvider, LocalAssetProvider, type VisualAssetProvider } from "./visual";
import { ExpressionSchema, type Expression } from "./domain";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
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
  /** Prostředí běhu (krok 7): dev | test | staging | prod. */
  environment: { name: string; label: string; allowLivePublish: boolean; paidApis: boolean; notes: string[] };
  /** Rozpočet – útrata dnes vs. denní strop (krok 7). */
  budget: { mode: string; currency: string; today: string; spent: number; cap: number | null; remaining: number | null };
  /** Zálohy stavu (krok 7). */
  snapshots: { enabled: boolean; count: number; latest: SnapshotManifest | null };
  /** Režim kontroly kvality (krok 7). */
  qualityGate: string;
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
  episodes: (Pick<EpisodeScript, "id" | "episodeNumber" | "title" | "logline" | "generatedBy" | "production" | "audio" | "video" | "pacing" | "estimatedDurationSec" | "qualityGate"> & { format: EpisodeFormat })[];
  /** Krok 9: režimy dílů (hlavní / krátký) a co dostane příští díl. */
  formats: Awaited<ReturnType<SeriesApp["formats"]>>;
  topVoters: Voter[];
  generator: { mode: ScriptGenerator["mode"]; model: string | null };
  tts: { provider: string; silent: boolean; piper: { installed: boolean; canInstall: boolean; installing: boolean; model: string } };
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
  /** Hlasy: pevně dané (testy) nebo vybrané podle konfigurace – po stažení Piperu se vyberou znovu. */
  private readonly fixedTts: TTSProvider | null;
  private ttsCache: TTSProvider | null = null;
  private voicesInstall: Promise<PiperStatus> | null = null;
  /** Průběh poslední instalace hlasů (pro dashboard). */
  private voicesLog: { lines: string[]; error: string | null } = { lines: [], error: null };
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
  /** Rozpočet placených kroků (krok 7). */
  readonly budget: BudgetKeeper;
  /** Zálohy stavu světa (krok 7). */
  readonly snapshots: SnapshotStore;
  /** Krok 8: metriky epizod a kol, ruční zásahy, přehled úspěšnosti. */
  readonly analytics: AnalyticsService;
  /** Krok 9: publikační kalendář (výstupy dílu × platformy, stavy a texty). */
  readonly distribution: DistributionService;

  get tts(): TTSProvider {
    if (this.fixedTts) return this.fixedTts;
    this.ttsCache ??= createTTSProvider(this.config);
    return this.ttsCache;
  }

  /** Stav offline českých hlasů (Piper). */
  voices(): PiperStatus & { active: string; installing: boolean; log: string[]; error: string | null } {
    return {
      ...piperStatus(this.config.tts.piperDir, this.config.audio.tts.piper.model),
      active: this.tts.name,
      installing: this.voicesInstall !== null,
      log: this.voicesLog.lines.slice(-8),
      error: this.voicesLog.error,
    };
  }

  /** Spustí stažení hlasů na pozadí (dashboard) a hned vrátí stav; průběh: GET /api/voices. */
  startVoicesInstall(): ReturnType<SeriesApp["voices"]> {
    if (!this.voicesInstall) {
      this.voicesLog = { lines: [], error: null };
      this.installVoices((m) => this.voicesLog.lines.push(m)).catch((err: unknown) => {
        this.voicesLog.error = err instanceof Error ? err.message : String(err);
      });
    }
    return this.voices();
  }

  /** Stáhne Piper + český hlas (≈ 90 MB) a přepne namlouvání na něj (pokud není ElevenLabs). */
  async installVoices(log: (msg: string) => void = () => undefined): Promise<PiperStatus> {
    this.voicesInstall ??= installPiper({ dir: this.config.tts.piperDir, models: [this.config.audio.tts.piper.model], log }).finally(() => {
      this.voicesInstall = null;
      this.ttsCache = null;
    });
    return this.voicesInstall;
  }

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
    this.fixedTts = opts.tts ?? null;
    this.renderer = opts.renderer ?? createVideoRenderer(this.config);
    this.assets = opts.assets ?? (() => createVisualAssetProvider(this.config));
    this.budget = new BudgetKeeper(this.ctx, (fn) => this.lock.run(fn));
    this.snapshots = new SnapshotStore(this.config.dataDir);
    this.analytics = new AnalyticsService(this.ctx);
    this.distribution = new DistributionService(this.ctx);
  }

  async init(): Promise<void> {
    // Krok 7: datová (a samostatná výstupní) složka patří jednomu prostředí – jinak srozumitelná chyba.
    const env = this.config.environment.name;
    const now = this.ctx.clock().toISOString();
    await claimDirectory(this.config.dataDir, env, now);
    const rel = path.relative(this.config.dataDir, this.config.outputDir);
    if (rel.startsWith("..") || path.isAbsolute(rel)) await claimDirectory(this.config.outputDir, env, now);
    if (this.config.environment.notes.length) {
      console.warn(`[prostředí ${env}] bez placených API: ${this.config.environment.notes.join(", ")}`);
    }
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
    // Ukázkové komunitní události (hlasování o nápisu, výzva…) se posunou o stejný čas jako kolo.
    const community = shiftCommunityTimes(world.community, now.getTime() - Date.parse(round.openedAt));
    await this.ctx.repo.commit({
      rounds: [{ ...round, openedAt: now.toISOString(), closesAt }],
      ...(community !== world.community ? { world: { ...world, community } } : {}),
    });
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
    const [budget, snaps, formats] = await Promise.all([this.budget.status(), this.snapshots.list(), this.formats()]);
    const envr = this.config.environment;
    return {
      environment: { name: envr.name, label: envr.label, allowLivePublish: envr.allowLivePublish, paidApis: envr.paidApis, notes: envr.notes },
      budget: { mode: budget.mode, currency: budget.currency, today: budget.today, spent: budget.spentToday.total, cap: budget.limits.daily.totalUsd, remaining: budget.remainingToday },
      snapshots: { enabled: this.config.operations.snapshots.enabled, count: snaps.length, latest: snaps[0] ?? null },
      qualityGate: this.config.operations.qualityGate.enforce,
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
      formats,
      episodes: episodes.map(({ id, episodeNumber, title, logline, generatedBy, production, audio, video, pacing, estimatedDurationSec, qualityGate, format }) => ({
        id,
        episodeNumber,
        format: format ?? "full_episode",
        title,
        logline,
        generatedBy,
        production,
        audio,
        video,
        pacing: pacing ?? null,
        estimatedDurationSec,
        qualityGate: qualityGate ?? null,
      })),
      topVoters: [...voters].sort((a, b) => b.points - a.points).slice(0, 10),
      generator: {
        mode: this.generator.mode,
        model: this.generator.mode === "claude" ? this.config.claude.model : null,
      },
      tts: {
        provider: this.tts.name,
        silent: this.tts.silent,
        piper: (({ installed, canInstall, installing, model }) => ({ installed, canInstall, installing, model }))(this.voices()),
      },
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
  async closeRoundAndGenerate(opts: { roundId?: string; format?: EpisodeFormat } & Trigger = {}): Promise<EpisodeCloseResult> {
    const round = await this.roundToClose(opts.roundId);
    // Neexistující / už uzavřené kolo: srozumitelná chyba bez zápisu do běhu dílu
    if (!round || round.status !== "open") return this.lock.run(() => closeRoundAndGenerateEpisode(this.ctx, this.pipelineDeps(), opts));
    return this.guardedClose(round.id, round.forEpisode, opts.trigger, (deps) => closeRoundAndGenerateEpisode(this.ctx, deps, { roundId: round.id, format: opts.format }));
  }
  /** Uzavře aktivní kolo, pokud mu vypršel čas. Volá ho plánovač serveru / `cli tick` / run-pipeline. */
  async closeExpiredRound(opts: { format?: EpisodeFormat } & Trigger = {}): Promise<EpisodeCloseResult | null> {
    const round = await this.roundToClose();
    if (!round || round.status !== "open" || this.ctx.clock().toISOString() < round.closesAt) return null;
    return this.guardedClose(round.id, round.forEpisode, opts.trigger, (deps) => closeExpiredRound(this.ctx, deps, { format: opts.format }));
  }

  /**
   * Uzavření kola s provozními pojistkami (krok 7):
   *  1. rozpočet scénáře (LLM) – v limitu / šablona místo Claude / zastavení,
   *  2. záloha stavu světa POD zámkem těsně před uzavřením kola a zápisem dílu,
   *  3. po zápisu dílu evidence skutečné útraty za tokeny.
   */
  private async guardedClose<T extends EpisodeCloseResult | null>(
    roundId: string,
    episodeNumber: number,
    trigger: string | undefined,
    close: (deps: ReturnType<SeriesApp["pipelineDeps"]>) => Promise<T>,
  ): Promise<T> {
    const episodeId = episodeIdFor(episodeNumber);
    const result = await this.trackClose(episodeNumber, trigger, async () => {
      const deps = await this.scriptDeps(episodeId);
      return this.lock.run(async () => {
        const round = await this.ctx.repo.getRound(roundId);
        if (round?.status === "open") await this.autoSnapshot("before_close", trigger, `Před uzavřením kola ${roundId} (díl ${episodeId})`);
        return close(deps);
      });
    });
    if (result) {
      await this.recordScriptSpend(result.episode);
      await this.recordAnalytics();
    }
    return result;
  }

  /** Generátor scénáře podle rozpočtu: v limitu = nastavený, jinak šablona (fallback) nebo chyba (block). */
  private async scriptDeps(episodeId: string) {
    const deps = this.pipelineDeps();
    if (this.generator.mode !== "claude") return deps;
    const decision = await this.budget.check("llm", episodeId, estimateLlm(this.config.production.costs, this.config.claude.model), { hasFallback: true });
    this.assertBudget(decision);
    if (decision.action === "fallback") return { generator: new TemplateScriptGenerator(), fallback: null, note: decision.message };
    return { ...deps, note: decision.action === "warn" ? decision.message : null };
  }

  private assertBudget(decision: BudgetDecision): void {
    if (decision.action === "block") throw new AppError(decision.message, 409, "budget_exceeded");
  }

  private async recordScriptSpend(episode: EpisodeScript): Promise<void> {
    const gb = episode.generatedBy;
    if (gb.mode !== "claude" || !gb.usage) return;
    await this.budget.record("llm", episode.id, actualLlm(this.config.production.costs, gb.model, gb.usage)).catch((err: Error) => console.warn(`Evidence útraty (LLM): ${err.message}`));
  }

  /** Automatická záloha (pod zámkem). Vypnuté zálohy = null; selhání zálohy krok zastaví (bez zálohy se nepokračuje). */
  private async autoSnapshot(reason: SnapshotReason, trigger: string | undefined, note: string): Promise<SnapshotManifest | null> {
    if (!this.config.operations.snapshots.enabled) return null;
    try {
      return await takeSnapshot(this.ctx, reason, { note, trigger: trigger ?? "manual" });
    } catch (err) {
      throw new AppError(`Zálohu stavu (${reason}) se nepodařilo uložit, krok se nespustil: ${(err as Error).message}`, 500, "snapshot_failed");
    }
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
  private pipelineDeps(): { generator: ScriptGenerator; fallback: ScriptGenerator | null; note?: string | null } {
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
      await this.recordAnalytics();
      throw err;
    }
    await this.runs.succeeded(n, step, t, note(result));
    await this.recordAnalytics();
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
  async generateEpisodeAudio(episodeId: string, opts: { onProgress?: (done: number, total: number) => void; provider?: TTSProvider; audioConfig?: AudioConfig } & Trigger = {}) {
    if (this.audioJobs.has(episodeId)) throw conflict(`Audio pro ${episodeId} se už generuje.`, "audio_in_progress");
    this.audioJobs.add(episodeId);
    try {
      let budgetNote: string | null = null;
      return await this.track(
        episodeId,
        "audio",
        opts.trigger,
        async () => {
          // Krok 7: rozpočet a limity rozsahu dílu před placeným namlouváním (vlastní nahrávka nic nestojí).
          const { provider, note } = opts.provider ? { provider: opts.provider, note: null } : await this.ttsForBudget(episodeId);
          budgetNote = note;
          const ep = await generateEpisodeAudio(this.ctx, provider, episodeId, { onProgress: opts.onProgress, runExclusive: (fn) => this.lock.run(fn), audioConfig: opts.audioConfig });
          if (!provider.silent && !opts.provider) await this.recordTtsSpend(ep);
          return ep;
        },
        (ep) => `${ep.audio?.lines ?? 0} replik, ${formatTime(ep.audio?.totalDurationSeconds ?? 0)} (${ep.audio?.provider ?? "?"})${budgetNote ? ` – ${budgetNote}` : ""}`,
      );
    } finally {
      this.audioJobs.delete(episodeId);
    }
  }
  // ── Vlastní namluvení: Word scénář → nahrávka → rozstřihání → audio ─────────────────────

  private episodeDir(episodeId: string): string {
    return path.join(this.config.outputDir, "episodes", episodeId);
  }

  private async speechUnitsFor(episodeId: string) {
    const [episode, characters, world] = await Promise.all([this.getEpisode(episodeId), this.ctx.repo.getCharacters(), this.ctx.repo.getWorld()]);
    return { episode, characters, world, units: speechUnits({ episode, characters, world, config: this.config.audio }) };
  }

  /** Word (.docx) se scénářem k namluvení. */
  async voiceoverDocx(episodeId: string): Promise<{ fileName: string; data: Buffer }> {
    const { episode, characters, world } = await this.speechUnitsFor(episodeId);
    const minSeconds = episode.format === "daily_short" ? 0 : 480;
    return { fileName: voiceoverFileName(episode), data: buildVoiceoverDocx({ episode, characters, world, config: this.config.audio, minSeconds }) };
  }

  async recordingStatus(episodeId: string): Promise<{ exists: boolean; meta: RecordingMeta | null; stale: string | null; ffmpeg: boolean; maxBytes: number }> {
    const { units } = await this.speechUnitsFor(episodeId);
    const meta = await readRecordingMeta(this.episodeDir(episodeId));
    return {
      exists: Boolean(meta),
      meta,
      stale: meta ? scriptMismatch(meta, units) : null,
      ffmpeg: Boolean(await findFfmpeg(this.config.render.ffmpegPath)),
      maxBytes: MAX_RECORDING_BYTES,
    };
  }

  /**
   * Nahrání vlastní nahrávky: uloží ji, rozstřihá podle scénáře a z klipů postaví audio dílu
   * (hudba, efekty a časová osa stejně jako u hlasu z TTS).
   */
  async uploadRecording(episodeId: string, data: Buffer, filename: string, opts: { minPauseSec?: number } & Trigger = {}) {
    if (this.audioJobs.has(episodeId)) throw conflict(`Audio pro ${episodeId} se právě generuje.`, "audio_in_progress");
    const { units } = await this.speechUnitsFor(episodeId);
    const ffmpeg = await findFfmpeg(this.config.render.ffmpegPath);
    if (!ffmpeg) throw new AppError("Na převod nahrávky je potřeba FFmpeg – spusť `npm install` (stáhne ho automaticky), nebo nastav FFMPEG_PATH.", 400, "ffmpeg_missing");
    const meta = await this.wrapAlignment(() =>
      importRecording({ epDir: this.episodeDir(episodeId), data, filename, units: units.map((u) => ({ key: u.key, text: u.text })), minPauseSec: opts.minPauseSec, ffmpegPath: ffmpeg.path, now: this.ctx.clock().toISOString() }),
    );
    return this.applyRecording(episodeId, meta, opts);
  }

  /** Znovu rozstřihá uloženou nahrávku (jiná minimální pauza) a přestaví audio. */
  async realignRecording(episodeId: string, opts: { minPauseSec: number } & Trigger) {
    if (this.audioJobs.has(episodeId)) throw conflict(`Audio pro ${episodeId} se právě generuje.`, "audio_in_progress");
    const { units } = await this.speechUnitsFor(episodeId);
    const meta = await this.wrapAlignment(() => realignRecording({ epDir: this.episodeDir(episodeId), units: units.map((u) => ({ key: u.key, text: u.text })), minPauseSec: opts.minPauseSec }));
    return this.applyRecording(episodeId, meta, opts);
  }

  private async applyRecording(episodeId: string, meta: RecordingMeta, opts: Trigger) {
    const current = await this.getEpisode(episodeId);
    // Vlastní nahrávka bývá kratší než syntetický hlas: pod minimem se pauzy mezi větami prodlouží.
    const minSec = pacingFor(this.config.production, episodeFormat(current)).minSec ?? 0;
    const plan = planRecordedTimeline(current, meta, this.config.audio.timeline, minSec);
    meta.timeline = { pauseBetweenLinesSec: plan.settings.pauseBetweenLinesSec, shotTailSec: plan.settings.shotTailSec, baseSec: plan.baseSec, totalSec: plan.totalSec, padded: plan.padded, shortBySec: plan.shortBySec, minSec };
    await writeRecordingMeta(this.episodeDir(episodeId), meta);
    const episode = await this.generateEpisodeAudio(episodeId, {
      trigger: opts.trigger,
      provider: new RecordedProvider(this.episodeDir(episodeId), meta),
      audioConfig: { ...this.config.audio, timeline: plan.settings },
    });
    return { report: meta.report, timeline: meta.timeline, audio: episode.audio ?? null, episode };
  }

  private async wrapAlignment<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof AlignmentError) throw new AppError(err.message, 400, "recording_invalid");
      throw err;
    }
  }

  /** TTS podle rozpočtu: placený poskytovatel v limitu, jinak mock (fallback) nebo chyba (block). */
  private async ttsForBudget(episodeId: string): Promise<{ provider: TTSProvider; note: string | null }> {
    if (this.tts.silent) return { provider: this.tts, note: null };
    const episode = await this.getEpisode(episodeId);
    const [characters, world] = await Promise.all([this.ctx.repo.getCharacters(), this.ctx.repo.getWorld()]);
    const speech = estimateEpisodeSpeech({ episode, characters, world, provider: this.tts, config: this.config.audio, outputRoot: this.config.outputDir });
    const budget = this.config.operations.budget;
    const decision = await this.budget.check("tts", episodeId, estimateTts(this.config.production.costs, this.tts.name, speech, budget.ttsCacheAware), {
      scope: {
        scenes: episode.scenes.length,
        lines: episode.scenes.reduce((n, s) => n + s.shots.reduce((m, sh) => m + sh.dialogue.length, 0), 0),
        chars: speech.chars,
      },
      hasFallback: true,
    });
    this.assertBudget(decision);
    if (decision.action === "fallback") return { provider: new MockTTSProvider(this.config.audio.tts.mock), note: decision.message };
    return { provider: this.tts, note: decision.action === "warn" ? decision.message : null };
  }

  private async recordTtsSpend(ep: EpisodeScript): Promise<void> {
    try {
      const file = ep.audio ? path.join(this.config.outputDir, ep.audio.manifestPath) : null;
      if (!file || !existsSync(file)) return;
      const manifest = AudioManifestSchema.parse(JSON.parse(await readFile(file, "utf8")));
      await this.budget.record("tts", ep.id, actualTts(this.config.production.costs, manifest));
    } catch (err) {
      console.warn(`Evidence útraty (TTS): ${(err as Error).message}`);
    }
  }

  /** Vizuální knihovna podle rozpočtu: generátor obrázků v limitu, jinak lokální knihovna (fallback) nebo chyba. */
  private async assetsForBudget(episodeId: string): Promise<{ assets: () => VisualAssetProvider; external: boolean; note: string | null }> {
    const probe = this.assets();
    if (probe.name === "local") return { assets: this.assets, external: false, note: null };
    const maxPerRun = this.config.visual.external.maxImagesPerRun;
    const decision = await this.budget.check("images", episodeId, estimateImages(this.config.production.costs, maxPerRun), { scope: { images: maxPerRun }, hasFallback: true });
    this.assertBudget(decision);
    if (decision.action === "fallback") {
      const local = { ...this.config, images: { ...this.config.images, provider: "local" as const } };
      return { assets: () => createVisualAssetProvider(local), external: false, note: decision.message };
    }
    return { assets: this.assets, external: true, note: decision.action === "warn" ? decision.message : null };
  }

  /**
   * Balíček obrázků (krok 15): pozadí všech lokací + všechny výrazy postav + zavřená pusa pro lip-sync.
   * Vygeneruje se jednou (Gemini / OpenAI), uloží do knihovny assets/ a používá ve všech dílech.
   */
  async assetPackStatus() {
    const [world, characters] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters()]);
    const local = new LocalAssetProvider({ assetsDir: this.config.images.assetsDir, placeholderDir: path.join(this.config.outputDir, ".visual-cache", "placeholders") });
    const items: { kind: "background" | "character"; id: string; label: string; ready: boolean }[] = [];
    for (const l of world.locations) items.push({ kind: "background", id: l.id, label: `Pozadí: ${l.name}`, ready: Boolean(local.findBackground({ locationId: l.id, location: l, timeOfDay: null })) });
    for (const c of characters) {
      for (const e of ExpressionSchema.options) {
        items.push({ kind: "character", id: `${c.id}:${e}`, label: `${c.nickname ?? c.name} – ${e}`, ready: Boolean(local.findCharacter({ characterId: c.id, character: c, expression: e }, true)) });
      }
      const closed = local.findCharacter({ characterId: c.id, character: c, expression: "talking", mouthClosed: true }, true);
      items.push({ kind: "character", id: `${c.id}:talking-closed`, label: `${c.nickname ?? c.name} – zavřená pusa`, ready: Boolean(closed?.file.includes("talking-closed")) });
    }
    const missing = items.filter((i) => !i.ready).length;
    const provider = this.config.images.provider;
    const generator = provider === "gemini" ? (this.config.tts.geminiApiKey ? "gemini" : null) : provider === "openai" || (provider === "auto" && this.config.images.openAiApiKey) ? (this.config.images.openAiApiKey ? "openai" : null) : null;
    return {
      total: items.length,
      ready: items.length - missing,
      missing,
      perImageUsd: this.config.production.costs.images.perImage,
      estimatedUsd: Math.round(missing * this.config.production.costs.images.perImage * 100) / 100,
      generator,
      howTo: generator ? null : "Do souboru .env přidej IMAGE_PROVIDER=gemini (klíč GEMINI_API_KEY už máš) a restartuj aplikaci. Obrázky z Gemini se platí (~0,04 USD za kus).",
      assetsDir: this.config.images.assetsDir,
      items,
    };
  }

  /** Vygeneruje dalších nejvýš `maxImages` chybějících obrázků balíčku (po dávkách, ať je útrata pod kontrolou). */
  async generateAssetPack(opts: { maxImages?: number } = {}) {
    const before = await this.assetPackStatus();
    if (!before.generator) throw new AppError(before.howTo ?? "Generátor obrázků není nastavený.", 400, "image_provider_missing");
    if (!before.missing) return { generated: 0, warnings: [] as string[], status: before };
    const max = Math.max(1, Math.min(40, opts.maxImages ?? 12));
    const decision = await this.budget.check("images", "knihovna", estimateImages(this.config.production.costs, Math.min(max, before.missing)), { scope: { images: Math.min(max, before.missing) }, hasFallback: false });
    this.assertBudget(decision);
    const all = ExpressionSchema.options as readonly Expression[];
    const provider = createVisualAssetProvider(this.config, { maxImagesPerRun: max, expressions: [...all] });
    const [world, characters] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters()]);
    const byId = new Map(before.items.map((i) => [i.id, i.ready]));
    for (const l of world.locations) {
      if (!byId.get(l.id)) await provider.background({ locationId: l.id, location: l, timeOfDay: null });
    }
    // Postava po postavě: nejdřív neutral (vzor), pak ostatní výrazy jako úpravy vzoru → stejný vzhled.
    for (const c of characters) {
      for (const e of ["neutral", ...all.filter((x) => x !== "neutral")] as Expression[]) {
        if (!byId.get(`${c.id}:${e}`)) await provider.character({ characterId: c.id, character: c, expression: e });
      }
      if (!byId.get(`${c.id}:talking-closed`)) await provider.character({ characterId: c.id, character: c, expression: "talking", mouthClosed: true });
    }
    const after = await this.assetPackStatus();
    const generated = Math.max(0, before.missing - after.missing);
    if (generated > 0) {
      await this.budget.record("images", "knihovna", actualImages(this.config.production.costs, generated, before.generator)).catch((err: Error) => console.warn(`Evidence útraty (obrázky): ${err.message}`));
    }
    return { generated, warnings: provider.warnings, status: after };
  }

  /** Vizuální plán dílu (co je kdy vidět) – bez renderu. */
  planEpisodeVisuals(episodeId: string, format?: AspectRatio) {
    return planEpisodeVisuals(this.ctx, episodeId, format);
  }
  /**
   * „Vygenerovat vizuály a vyrenderovat video“ (preview = rychlý náhled). Render běží mimo zámek,
   * uložení výsledku pod zámkem. Chybí-li audio, nejdřív se vygeneruje. Celý render se zapisuje do běhu dílu.
   */
  async renderEpisodeVideo(
    episodeId: string,
    opts: { preview?: boolean; seconds?: number; from?: number; format?: AspectRatio; onProgress?: (fraction: number, stage: string) => void } & Trigger = {},
  ) {
    if (this.videoJobs.has(episodeId)) throw conflict(`Video pro ${episodeId} se už renderuje.`, "video_in_progress");
    this.videoJobs.add(episodeId);
    try {
      const episode = await this.getEpisode(episodeId);
      if (!episode.audio) await this.generateEpisodeAudio(episodeId, { trigger: opts.trigger });
      let budgetNote: string | null = null;
      const render = async () => {
        const chosen = await this.assetsForBudget(episodeId);
        budgetNote = chosen.note;
        const ep = await generateEpisodeVideo(this.ctx, { assets: chosen.assets, renderer: this.renderer }, episodeId, { ...opts, runExclusive: (fn) => this.lock.run(fn) });
        const generated = ep.video?.assets.generated ?? 0;
        if (chosen.external && generated > 0) {
          await this.budget.record("images", episodeId, actualImages(this.config.production.costs, generated, "generátor")).catch((err: Error) => console.warn(`Evidence útraty (obrázky): ${err.message}`));
        }
        return ep;
      };
      // Náhled a varianta v jiném poměru stran se do běhu dílu nezapisují (nemění jeho stav).
      if (opts.preview || (opts.format && opts.format !== mainAspectOf(this.ctx, episode))) return await render();
      const ep = await this.track(episodeId, "video", opts.trigger, render, (ep) => {
        const v = ep.video?.full;
        const gate = ep.qualityGate?.video;
        return `${v ? `${v.width}×${v.height}, ${formatTime(v.durationSeconds)}` : "video hotové"}${gate ? `, kontrola kvality ${gate.status}` : ""}${budgetNote ? ` – ${budgetNote}` : ""}`;
      });
      await this.autoPlanDistribution(episodeId);
      return ep;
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
        await this.autoPlanDistribution(episodeId);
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
        await this.recordAnalytics();
        await this.autoPlanDistribution(episodeId);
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
    await this.lock.run(() => this.autoSnapshot("before_fix_pacing", "manual", `Před úpravou tempa dílu ${episodeId}`));
    const result = await fixEpisodePacing(this.ctx, episodeId, (fn) => this.lock.run(fn));
    await this.intervention({ kind: "pacing_fix", area: "script", episodeId, note: result.changes.slice(0, 3).join("; ") });
    return result;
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
    await this.intervention({ kind: "manual_ingest", area: "voting", roundId: result!.roundId, by: entry.by ?? null, note: `Ruční zadání: ${entry.source ?? "manual"}` });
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

  // ── krok 7: provoz – rozpočet, zálohy, kontrola kvality ──

  budgetStatus(): Promise<BudgetStatus> {
    return this.budget.status();
  }

  listSnapshots(): Promise<SnapshotManifest[]> {
    return this.snapshots.list();
  }
  /** Ruční záloha stavu světa (nemaže se automaticky). */
  createSnapshot(opts: { note?: string } & Trigger = {}): Promise<SnapshotManifest> {
    return this.lock.run(() => takeSnapshot(this.ctx, "manual", { note: opts.note ?? null, trigger: opts.trigger ?? "manual" }));
  }
  /** Co by návrat na zálohu změnil (bez zápisu). */
  async previewRollback(ref: string): Promise<{ snapshot: SnapshotManifest; diff: SnapshotDiff }> {
    const manifest = await this.snapshots.resolve(ref);
    const { state } = await this.snapshots.read(manifest.id);
    return { snapshot: manifest, diff: diffStates(await this.ctx.repo.exportState(), state) };
  }
  /** Návrat stavu světa na zálohu (id, „latest“, „previous“ nebo začátek id). */
  async rollback(ref: string, opts: { force?: boolean } & Trigger = {}): Promise<RollbackResult> {
    if (this.audioJobs.size || this.videoJobs.size || this.publishJobs.size) {
      throw conflict("Právě běží produkce (audio, video nebo publikace) – návrat na zálohu počká, až doběhne.", "production_in_progress");
    }
    const result = await this.lock.run(() => rollbackToSnapshot(this.ctx, ref, { force: opts.force, trigger: opts.trigger }));
    await this.intervention({ kind: "rollback", area: "world", by: opts.trigger ?? "manual", note: `Návrat na ${result.snapshot.id}` });
    await this.recordAnalytics();
    return result;
  }

  /**
   * Znovu spustí kontrolu kvality (video i balíček) nad existujícími výstupy – bez renderu.
   * Hodí se po ruční opravě souboru nebo po změně limitů v config/operations.json.
   */
  async runQualityGate(episodeId: string): Promise<{ video: QualityGateResult | null; package: QualityGateResult | null; report: string }> {
    const episode = await this.getEpisode(episodeId);
    const cfg = this.config.operations.qualityGate;
    const now = this.ctx.clock().toISOString();
    const video = episode.video?.full
      ? await runVideoGate({ episode, outputRoot: this.config.outputDir, cfg, targetSec: gateTargetSec(cfg, pacingFor(this.config.production, episodeFormat(episode)).targetSec, episode), minSec: pacingFor(this.config.production, episodeFormat(episode)).minSec ?? null, now })
      : null;
    const pkg = await readPublicationPackage(this.config.outputDir, episodeId);
    const pack = pkg
      ? await runPackageGate({ episode, pkg, currentFingerprint: packageFingerprint(episode, this.config.publish.settings), outputRoot: this.config.outputDir, cfg, now })
      : null;
    await this.lock.run(async () => {
      const fresh = await this.ctx.repo.getEpisode(episodeId);
      if (!fresh) throw notFound(`Díl ${episodeId}`);
      await this.ctx.repo.commit({ episodes: [{ ...fresh, qualityGate: { video, package: pack } }] });
    });
    const report = await writeGateReport(this.config.outputDir, episodeId, { video, package: pack });
    await this.intervention({ kind: "gate_recheck", area: pack ? "package" : "video", episodeId, note: `video ${video?.status ?? "–"}, balíček ${pack?.status ?? "–"}` });
    return { video, package: pack, report };
  }

  // ── krok 8: komunita, katalog nápadů, analytika ──

  /** Komunitní události (po posunu v čase: prošlá hlasování uzavřená, výzvy a milníky vyhodnocené). */
  async listCommunity(): Promise<{ events: CommunityEvent[]; next: CommunityBrief[]; nextEpisode: number; maxPerEpisode: number }> {
    const state = await this.mutateCommunity((s, c) => refreshCommunity(s, { world: c.world, rounds: c.rounds, now: c.now }).state, { onlyIfChanged: true });
    const [world, characters] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters()]);
    const nextEpisode = world.currentEpisode + 1;
    const next = buildCommunityBriefs(eventsForEpisode(state, nextEpisode, this.config.community.events.maxPerEpisode), { world, characters });
    return { events: [...state.events].reverse(), next, nextEpisode, maxPerEpisode: this.config.community.events.maxPerEpisode };
  }
  async getCommunityEvent(ref: string): Promise<CommunityEvent> {
    const id = await this.communityId(ref);
    return (await this.ctx.repo.getWorld()).community.events.find((e) => e.id === id)!;
  }
  /** ID události: celé, jednoznačný začátek, nebo jen pořadové číslo („3“ = ce-3-…). */
  private async communityId(ref: string): Promise<string> {
    const events = (await this.ctx.repo.getWorld()).community.events;
    const r = ref.trim();
    if (events.some((e) => e.id === r)) return r;
    const prefix = /^\d+$/.test(r) ? `ce-${r}-` : /^ce-\d+$/.test(r) ? `${r}-` : r;
    const hits = events.filter((e) => e.id.startsWith(prefix));
    if (hits.length === 1) return hits[0]!.id;
    if (hits.length > 1) throw new AppError(`„${ref}“ odpovídá víc událostem: ${hits.map((h) => h.id).join(", ")}`, 400, "ambiguous_event");
    throw notFound(`Komunitní událost ${ref}`);
  }
  /** Nová komunitní událost: výzva, hlasování o detailu, speciální zápas, milník kasy nebo nápad diváka. */
  async createCommunityEvent(input: CreateEventInput): Promise<CommunityEvent> {
    let created: CommunityEvent | null = null;
    await this.mutateCommunity((s, c) => {
      const r = createCommunityEvent(s, input, c);
      created = r.event;
      // Milník / výzva může být splněná hned při založení.
      return refreshCommunity(r.state, { world: c.world, rounds: c.rounds, now: c.now }).state;
    });
    return this.getCommunityEvent(created!.id);
  }
  /** Schválení / zamítnutí (moderace) – nápady diváků projdou do scénáře až po schválení. */
  async moderateCommunityEvent(ref: string, decision: { approve: boolean; by?: string; note?: string | null }): Promise<CommunityEvent> {
    const id = await this.communityId(ref);
    await this.mutateCommunity((s, c) => moderateCommunityEvent(s, id, decision, c));
    await this.intervention({ kind: "community_moderation", area: "community", by: decision.by ?? null, note: `${decision.approve ? "Schváleno" : "Zamítnuto"}: ${id}` });
    return this.getCommunityEvent(id);
  }
  async voteCommunityPoll(ref: string, input: { voterId: string; optionId: string }): Promise<CommunityEvent> {
    const id = await this.communityId(ref);
    await this.mutateCommunity((s, c) => voteCommunityPoll(s, id, input, c.now));
    return this.getCommunityEvent(id);
  }
  async suggestCommunityOption(ref: string, input: { by: string; label: string; value?: string }): Promise<CommunityEvent> {
    const id = await this.communityId(ref);
    await this.mutateCommunity((s, c) => suggestPollOption(s, id, input, c).state);
    return this.getCommunityEvent(id);
  }
  async closeCommunityPoll(ref: string, opts: { force?: boolean } = {}): Promise<CommunityEvent> {
    const id = await this.communityId(ref);
    await this.mutateCommunity((s, c) => closeCommunityPoll(s, id, c.now, opts));
    return this.getCommunityEvent(id);
  }
  /** Co z katalogu nápadů by dostal příští díl (náhled, nic se neukládá). */
  async libraryPreview(): Promise<LibraryPick> {
    const [world, characters] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters()]);
    const lib = this.config.community.library;
    return pickFromLibrary(this.config.storyLibrary, {
      world,
      characters,
      episodeNumber: world.currentEpisode + 1,
      cooldownEpisodes: lib.cooldownEpisodes,
      tagCooldownEpisodes: lib.tagCooldownEpisodes,
      offer: lib.offer,
      seed: world.activeRoundId ?? "preview",
    });
  }

  /** Přehled úspěšnosti epizod a hlasování (přepočítá a uloží metriky). */
  analyticsReport(): Promise<AnalyticsReport> {
    return this.analytics.report();
  }
  async analyticsMarkdown(): Promise<string> {
    return formatAnalyticsReport(await this.analyticsReport());
  }
  // ── krok 9: formáty dílů a publikační kalendář ──

  /** Režimy dílů (hlavní / krátký), jejich délky a poměr stran + jaký formát dostane příští díl bez volby. */
  async formats() {
    const f = this.config.production.formats;
    const world = await this.ctx.repo.getWorld();
    const nextNumber = world.currentEpisode + 1;
    const choices = formatChoices(f).map((c) => ({ ...c, ...lengthRangeFor(this.config.production, world, c.id) }));
    return { default: f.default, fullEvery: f.fullEvery, nextEpisode: nextNumber, nextFormat: defaultFormatFor(this.config.production, nextNumber), choices };
  }

  /** Kalendář výstupů (filtr: díl, platforma, stav). */
  listDistribution(filter: DistributionFilter = {}): Promise<DistributionView> {
    return this.distribution.list(filter);
  }
  /** Markdown přehled kalendáře (stejný jako OUTPUT_DIR/distribution-calendar.md). */
  async distributionMarkdown(filter: DistributionFilter = {}): Promise<string> {
    const view = await this.listDistribution(filter);
    return formatCalendar(view.entries, view.timezone);
  }
  /** Připraví výstupy a texty dílu pro všechny povolené platformy (OUTPUT_DIR/episodes/<id>/distribution/). */
  async planDistribution(episodeId: string): Promise<DistributionEntry[]> {
    await this.getEpisode(episodeId);
    return this.distribution.plan(episodeId);
  }
  scheduleDistribution(idOrEpisode: string, opts: { at?: string; platform?: PlatformId } = {}): Promise<DistributionEntry[]> {
    return this.distribution.schedule(idOrEpisode, opts);
  }
  publishDistribution(id: string, opts: { url?: string | null; note?: string } = {}): Promise<DistributionEntry[]> {
    return this.distribution.publish(id, opts);
  }
  skipDistribution(id: string, opts: { note?: string } = {}): Promise<DistributionEntry[]> {
    return this.distribution.skip(id, opts);
  }
  unscheduleDistribution(id: string): Promise<DistributionEntry[]> {
    return this.distribution.unschedule(id);
  }
  /** Po videu / balíčku / publikaci se kalendář sám obnoví (DISTRIBUTION autoPlan) – best effort. */
  private async autoPlanDistribution(episodeId: string): Promise<void> {
    if (!this.config.distribution.autoPlan) return;
    await this.distribution.plan(episodeId).then(
      () => undefined,
      (err: Error) => console.warn(`Publikační kalendář: ${err.message}`),
    );
  }

  /** Záznam metrik po kroku – best effort (chyba analytiky nikdy nezastaví produkci). */
  private async recordAnalytics(): Promise<void> {
    await this.analytics.refresh().then(
      () => undefined,
      (err: Error) => console.warn(`Analytika: ${err.message}`),
    );
  }
  private async intervention(input: InterventionInput): Promise<void> {
    await this.analytics.logIntervention(input).then(
      () => undefined,
      (err: Error) => console.warn(`Analytika (zásah): ${err.message}`),
    );
  }
  /** Úprava stavu komunity pod zámkem aplikace a uložení se světem (zálohy a návrat ji pokrývají). */
  private mutateCommunity(
    fn: (state: CommunityState, c: CommunityCtx & { rounds: VotingRound[] }) => CommunityState,
    opts: { onlyIfChanged?: boolean } = {},
  ): Promise<CommunityState> {
    return this.lock.run(async () => {
      const [world, characters, rounds] = await Promise.all([this.ctx.repo.getWorld(), this.ctx.repo.getCharacters(), this.ctx.repo.listRounds()]);
      const now = this.ctx.clock().toISOString();
      const next = fn(world.community, { world, characters, cfg: this.config.community, now, rounds });
      if (opts.onlyIfChanged && JSON.stringify(next) === JSON.stringify(world.community)) return next;
      await this.ctx.repo.commit({ world: { ...world, community: next, updatedAt: now } });
      return next;
    });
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
    if (opts.force?.length) {
      await this.intervention({ kind: "force_rerun", area: opts.force[0] as InterventionInput["area"], episodeId: opts.episodeId ?? null, by: trigger, note: `Vynucený přepočet: ${opts.force.join(", ")}` });
    }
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
          unavailable: async (step) => {
            if (step !== "video") return null;
            const check = await this.renderer.check();
            return check.ok ? null : `${check.detail} Díl počká s audiem; po zprovoznění renderu pipeline pokračuje.`;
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
      await this.recordAnalytics();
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
  /** Reset dat ze seedu (předtím záloha). V ostrém prostředí (prod) jen s `force` – a nikdy z dashboardu. */
  reset(opts: { force?: boolean } & Trigger = {}) {
    if (this.config.environment.name === "prod" && !opts.force) {
      return Promise.reject(new AppError("Reset ostrých dat (APP_ENV=prod) je z bezpečnosti zakázaný. Z CLI: npm run cli -- reset --force (předtím se uloží záloha).", 403, "reset_forbidden"));
    }
    return this.lock.run(async () => {
      await this.autoSnapshot("before_reset", opts.trigger, "Před resetem dat ze seedu");
      await this.ctx.repo.reset();
      await this.reanchorSeedRound();
    }).then(() => this.intervention({ kind: "reset", area: "world", by: opts.trigger ?? "manual", note: `Reset dat (${this.config.environment.name})` })).then(() => undefined);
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
