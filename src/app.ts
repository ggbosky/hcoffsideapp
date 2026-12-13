import { createTTSProvider, type TTSProvider } from "./audio";
import { loadConfig, type AppConfig } from "./config";
import type { Character, EpisodeScript, RoundEvaluation, Voter, VotingRound, WorldState } from "./domain";
import { recordInteraction, type InteractionInput } from "./economy";
import { createProviders, type ProductionProviders } from "./integrations";
import { generateEpisodeAudio } from "./pipeline/audio-pipeline";
import { closeExpiredRound, closeRoundAndGenerateEpisode } from "./pipeline/episode-pipeline";
import { produceEpisode } from "./pipeline/production-pipeline";
import { generateEpisodeVideo, planEpisodeVisuals } from "./pipeline/video-pipeline";
import { createVideoRenderer, type VideoRenderer } from "./renderer";
import { createScriptGenerator, TemplateScriptGenerator, type ScriptGenerator } from "./script-generator";
import { Mutex } from "./shared/mutex";
import { systemClock, type Clock, type ServiceContext } from "./shared/context";
import { conflict, notFound } from "./shared/errors";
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
  providers?: ProductionProviders;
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
  /** Typy interakcí a jejich body (z config/economy.json) – pro UI. */
  interactions: { type: string; label: string; points: number; limit: { scope: string; max: number } }[];
  nextMilestone: WorldState["milestones"][number] | null;
  episodes: Pick<EpisodeScript, "id" | "episodeNumber" | "title" | "logline" | "generatedBy" | "production" | "audio" | "video">[];
  topVoters: Voter[];
  generator: { mode: ScriptGenerator["mode"]; model: string | null };
  tts: { provider: string; silent: boolean };
  video: { renderer: string; ok: boolean; detail: string; images: string; previewSeconds: number };
}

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
  private readonly providers: ProductionProviders;
  private readonly lock = new Mutex();
  /** Díly, pro které právě běží namlouvání (ochrana proti dvojímu spuštění). */
  private readonly audioJobs = new Set<string>();
  /** Díly, pro které právě běží render videa. */
  private readonly videoJobs = new Set<string>();

  constructor(opts: AppOptions = {}) {
    this.config = opts.config ?? loadConfig();
    this.ctx = {
      config: this.config,
      repo: opts.repo ?? new JsonFileRepository(this.config.dataDir, this.config.seedDir),
      clock: opts.clock ?? systemClock,
    };
    this.generator = opts.generator ?? createScriptGenerator(this.config);
    this.providers = opts.providers ?? createProviders(this.config);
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
    const [world, characters, episodes, voters, render] = await Promise.all([
      repo.getWorld(),
      repo.getCharacters(),
      repo.listEpisodes(),
      repo.getVoters(),
      this.renderer.check(),
    ]);
    const active = world.activeRoundId ? await repo.getRound(world.activeRoundId) : null;
    return {
      world,
      characters,
      activeRound: active ? { ...active, liveTally: tallyVotes(active) } : null,
      preview: active?.status === "open" ? await previewRound(this.ctx, active.id) : null,
      interactions: Object.entries(this.config.economy.interactions).map(([type, r]) => ({ type, ...r })),
      nextMilestone: nextMilestone(world),
      episodes: episodes.map(({ id, episodeNumber, title, logline, generatedBy, production, audio, video }) => ({
        id,
        episodeNumber,
        title,
        logline,
        generatedBy,
        production,
        audio,
        video,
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
  /** „Uzavřít kolo a vygenerovat další díl“ (bez roundId = aktivní kolo). */
  closeRoundAndGenerate(opts: { roundId?: string } = {}) {
    return this.lock.run(() => closeRoundAndGenerateEpisode(this.ctx, this.pipelineDeps(), opts));
  }
  /** Uzavře aktivní kolo, pokud mu vypršel čas. Volá ho plánovač serveru / `cli tick`. */
  closeExpiredRound() {
    return this.lock.run(() => closeExpiredRound(this.ctx, this.pipelineDeps()));
  }
  private pipelineDeps() {
    const fallback = this.config.fallbackOnError && this.generator.mode !== "template" ? new TemplateScriptGenerator() : null;
    return { generator: this.generator, fallback };
  }
  /**
   * „Vygenerovat audio pro epizodu“. Namlouvání běží mimo zámek (trvá dlouho),
   * uložení výsledku pod zámkem.
   */
  async generateEpisodeAudio(episodeId: string, opts: { onProgress?: (done: number, total: number) => void } = {}) {
    if (this.audioJobs.has(episodeId)) throw conflict(`Audio pro ${episodeId} se už generuje.`, "audio_in_progress");
    this.audioJobs.add(episodeId);
    try {
      return await generateEpisodeAudio(this.ctx, this.tts, episodeId, {
        onProgress: opts.onProgress,
        runExclusive: (fn) => this.lock.run(fn),
      });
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
   * uložení výsledku pod zámkem. Chybí-li audio, nejdřív se vygeneruje.
   */
  async renderEpisodeVideo(
    episodeId: string,
    opts: { preview?: boolean; seconds?: number; from?: number; onProgress?: (fraction: number, stage: string) => void } = {},
  ) {
    if (this.videoJobs.has(episodeId)) throw conflict(`Video pro ${episodeId} se už renderuje.`, "video_in_progress");
    this.videoJobs.add(episodeId);
    try {
      const episode = await this.getEpisode(episodeId);
      if (!episode.audio) await this.generateEpisodeAudio(episodeId);
      return await generateEpisodeVideo(this.ctx, { assets: this.assets, renderer: this.renderer }, episodeId, {
        ...opts,
        runExclusive: (fn) => this.lock.run(fn),
      });
    } finally {
      this.videoJobs.delete(episodeId);
    }
  }
  /** Celá produkce: audio → vizuály a video → publikace (chybějící kroky se doplní). */
  async produceEpisode(episodeId: string) {
    const episode = await this.getEpisode(episodeId);
    if (!episode.audio) await this.generateEpisodeAudio(episodeId);
    if (!(await this.getEpisode(episodeId)).video?.full) await this.renderEpisodeVideo(episodeId);
    return this.lock.run(() => produceEpisode(this.ctx, this.providers, episodeId));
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
