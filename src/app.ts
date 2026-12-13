import { createTTSProvider, type TTSProvider } from "./audio";
import { loadConfig, type AppConfig } from "./config";
import type { Character, EpisodeScript, RoundEvaluation, Voter, VotingRound, WorldState } from "./domain";
import { recordInteraction, type InteractionInput } from "./economy";
import { createProviders, type ProductionProviders } from "./integrations";
import { generateEpisodeAudio } from "./pipeline/audio-pipeline";
import { closeExpiredRound, closeRoundAndGenerateEpisode } from "./pipeline/episode-pipeline";
import { produceEpisode } from "./pipeline/production-pipeline";
import { createScriptGenerator, TemplateScriptGenerator, type ScriptGenerator } from "./script-generator";
import { Mutex } from "./shared/mutex";
import { systemClock, type Clock, type ServiceContext } from "./shared/context";
import { conflict, notFound } from "./shared/errors";
import { JsonFileRepository } from "./storage/json-file-repository";
import type { Repository } from "./storage/repository";
import { castVote, openRound, previewRound, tallyVotes, type CastVoteInput, type NextRoundProposal } from "./voting";
import { nextMilestone } from "./world-state";

export interface AppOptions {
  config?: AppConfig;
  repo?: Repository;
  clock?: Clock;
  generator?: ScriptGenerator;
  providers?: ProductionProviders;
  tts?: TTSProvider;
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
  episodes: Pick<EpisodeScript, "id" | "episodeNumber" | "title" | "logline" | "generatedBy" | "production" | "audio">[];
  topVoters: Voter[];
  generator: { mode: ScriptGenerator["mode"]; model: string | null };
  tts: { provider: string; silent: boolean };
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
  private readonly providers: ProductionProviders;
  private readonly lock = new Mutex();
  /** Díly, pro které právě běží namlouvání (ochrana proti dvojímu spuštění). */
  private readonly audioJobs = new Set<string>();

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
    const [world, characters, episodes, voters] = await Promise.all([
      repo.getWorld(),
      repo.getCharacters(),
      repo.listEpisodes(),
      repo.getVoters(),
    ]);
    const active = world.activeRoundId ? await repo.getRound(world.activeRoundId) : null;
    return {
      world,
      characters,
      activeRound: active ? { ...active, liveTally: tallyVotes(active) } : null,
      preview: active?.status === "open" ? await previewRound(this.ctx, active.id) : null,
      interactions: Object.entries(this.config.economy.interactions).map(([type, r]) => ({ type, ...r })),
      nextMilestone: nextMilestone(world),
      episodes: episodes.map(({ id, episodeNumber, title, logline, generatedBy, production, audio }) => ({
        id,
        episodeNumber,
        title,
        logline,
        generatedBy,
        production,
        audio,
      })),
      topVoters: [...voters].sort((a, b) => b.points - a.points).slice(0, 10),
      generator: {
        mode: this.generator.mode,
        model: this.generator.mode === "claude" ? this.config.claude.model : null,
      },
      tts: { provider: this.tts.name, silent: this.tts.silent },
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
  /** Postprodukce; chybí-li audio, nejdřív ho vygeneruje. */
  async produceEpisode(episodeId: string) {
    const episode = await this.getEpisode(episodeId);
    if (!episode.audio) await this.generateEpisodeAudio(episodeId);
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
