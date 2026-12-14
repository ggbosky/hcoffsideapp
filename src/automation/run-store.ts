import { existsSync } from "node:fs";
import path from "node:path";
import type { Approval, PipelineFailure, PipelineRun, PipelineStage, PipelineStep, Publication, RunEvent } from "../domain";
import { PIPELINE_STEPS } from "../domain";
import { packageFingerprint, readPublicationPackage, type PublishConfig } from "../publisher";
import { episodeId as episodeIdFor } from "../script-generator/assemble";
import { AppError } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import {
  approvalValid,
  deriveStage,
  isStepDone,
  nextAction,
  nextStep,
  publicationValid,
  rejectionValid,
  STAGE_LABELS,
  STEP_LABELS,
  type EpisodeFacts,
} from "./state";

const HISTORY_LIMIT = 200;

export interface RunModeSettings {
  dryRun: boolean;
  settings: PublishConfig;
}

export interface PipelineStepView {
  step: PipelineStep;
  label: string;
  done: boolean;
  status: "done" | "pending" | "running" | "failed" | "waiting";
  attempts: number;
  note: string | null;
  at: string | null;
}

/** Přehled běhu jednoho dílu pro CLI, API a dashboard. */
export interface PipelineView {
  episodeNumber: number;
  episodeId: string | null;
  title: string | null;
  roundId: string | null;
  stage: PipelineStage;
  stageLabel: string;
  nextStep: PipelineStep | null;
  nextAction: string;
  steps: PipelineStepView[];
  failure: PipelineFailure | null;
  approval: (Approval & { valid: boolean }) | null;
  publication: (Publication & { valid: boolean }) | null;
  packageFingerprint: string | null;
  currentFingerprint: string | null;
  history: RunEvent[];
}

/**
 * Záznamy běhů pipeline (data/runtime/pipeline-runs.json): pokusy a chyby kroků, schválení,
 * publikace a historie. Fáze se vždy přepočítá z faktů (state.ts), takže sedí i po ručních zásazích.
 */
export class RunStore {
  constructor(
    private readonly ctx: ServiceContext,
    private readonly exclusive: <T>(fn: () => Promise<T>) => Promise<T>,
    private readonly mode: () => RunModeSettings,
  ) {}

  async facts(episodeNumber: number, run?: PipelineRun | null): Promise<EpisodeFacts> {
    const { repo, config } = this.ctx;
    const { dryRun, settings } = this.mode();
    const episode = await repo.getEpisode(episodeIdFor(episodeNumber));
    const rounds = await repo.listRounds();
    const round = (episode ? rounds.find((r) => r.id === episode.basedOn.roundId) : null) ?? rounds.filter((r) => r.forEpisode === episodeNumber).at(-1) ?? null;
    const out = config.outputDir;
    const exists = (rel: string | null | undefined) => Boolean(rel && existsSync(path.join(out, rel)));
    const a = episode?.audio;
    const audioReady = Boolean(a && exists(a.manifestPath) && (!a.fullMixPath || exists(a.fullMixPath)));
    const full = episode?.video?.full;
    // Kontrola kvality (krok 7): selhaná kontrola v režimu block díl zastaví (platí jen pro stejné video / balíček).
    const gates = episode?.qualityGate;
    const blocking = config.operations.qualityGate.enforce === "block";
    const videoGateFailed = Boolean(blocking && full && gates?.video && gates.video.subject === full.renderedAt && gates.video.status === "fail");
    const videoReady = Boolean(audioReady && full && exists(full.path) && Date.parse(full.renderedAt) >= Date.parse(a!.generatedAt) && !videoGateFailed);
    const pkg = episode ? await readPublicationPackage(out, episode.id) : null;
    const packageGateFailed = Boolean(blocking && pkg && gates?.package && gates.package.subject === pkg.fingerprint && gates.package.status === "fail");
    return {
      episodeNumber,
      round,
      episode,
      audioReady,
      videoReady,
      packageFingerprint: pkg?.fingerprint ?? null,
      videoGateFailed,
      packageGateFailed,
      currentFingerprint: episode ? packageFingerprint(episode, settings) : null,
      run: run === undefined ? await this.get(episodeNumber) : run,
      requireApproval: settings.pipeline.requireApproval,
      dryRun,
    };
  }

  async get(episodeNumber: number): Promise<PipelineRun | null> {
    return (await this.ctx.repo.listRuns()).find((r) => r.episodeNumber === episodeNumber) ?? null;
  }

  /** Čísla dílů, které mají běh: všechny díly + díl, o kterém se právě hlasuje. */
  async episodeNumbers(): Promise<number[]> {
    const [episodes, world, runs] = await Promise.all([this.ctx.repo.listEpisodes(), this.ctx.repo.getWorld(), this.ctx.repo.listRuns()]);
    const nums = new Set([...episodes.map((e) => e.episodeNumber), ...runs.map((r) => r.episodeNumber)]);
    if (world.activeRoundId) {
      const round = await this.ctx.repo.getRound(world.activeRoundId);
      if (round) nums.add(round.forEpisode);
    }
    return [...nums].sort((a, b) => a - b);
  }

  async view(episodeNumber: number): Promise<PipelineView> {
    const f = await this.facts(episodeNumber);
    return toView(f);
  }

  async list(): Promise<PipelineView[]> {
    return Promise.all((await this.episodeNumbers()).map((n) => this.view(n)));
  }

  // ── zápisy (pod zámkem aplikace) ─────────────────────────────────────────

  started(n: number, step: PipelineStep, trigger: string | null, note = "") {
    return this.update(n, (run, at) => {
      const s = attempt(run, step);
      run.steps[step] = { ...s, status: "running", attempts: s.attempts + 1, startedAt: at, finishedAt: null, note: note || null };
      event(run, { at, step, event: "started", note: note || STEP_LABELS[step], trigger });
    });
  }

  succeeded(n: number, step: PipelineStep, trigger: string | null, note: string) {
    return this.update(n, (run, at) => {
      const s = attempt(run, step);
      run.steps[step] = { ...s, status: "done", consecutiveFailures: 0, finishedAt: at, note };
      if (run.failure?.step === step) run.failure = null;
      event(run, { at, step, event: "done", note, trigger });
    });
  }

  failed(n: number, step: PipelineStep, trigger: string | null, err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    const code = err instanceof AppError ? err.code : ((err as { code?: string })?.code ?? null);
    return this.update(n, (run, at) => {
      const s = attempt(run, step);
      const attempts = Math.max(1, s.attempts);
      run.steps[step] = { ...s, attempts, status: "failed", consecutiveFailures: s.consecutiveFailures + 1, finishedAt: at, note: reason };
      run.failure = { step, reason, code: typeof code === "string" ? code : null, at, attempt: attempts };
      event(run, { at, step, event: "failed", note: reason, trigger });
    });
  }

  /** Schválení / zamítnutí aktuálního balíčku. */
  decide(n: number, decision: "approved" | "rejected", by: string, note: string | null, trigger: string | null) {
    return this.exclusive(async () => {
      const f = await this.facts(n);
      if (!f.episode) throw new AppError(`Díl ${n} zatím neexistuje.`, 409, "episode_missing");
      if (!isStepDone("package", f)) {
        throw new AppError(`Díl ${f.episode.id} nemá aktuální publikační balíček – nejdřív ho připrav (npm run cli -- package ${f.episode.id}).`, 409, "package_missing");
      }
      if (publicationValid(f) && !f.run?.publication?.dryRun) throw new AppError(`Díl ${f.episode.id} už je zveřejněný.`, 409, "already_published");
      return this.write(f, (run, at) => {
        run.approval = { status: decision, by, note, at, packageFingerprint: f.currentFingerprint! };
        if (run.failure?.step === "approval") run.failure = null;
        event(run, { at, step: "approval", event: decision, note: `${by}${note ? `: ${note}` : ""}`, trigger });
      });
    });
  }

  recordPublication(n: number, publication: Publication, trigger: string | null) {
    return this.update(n, (run, at) => {
      const s = attempt(run, "publish");
      run.publication = publication;
      run.steps.publish = { ...s, status: "done", consecutiveFailures: 0, finishedAt: at, note: publication.note };
      if (run.failure?.step === "publish") run.failure = null;
      event(run, { at, step: "publish", event: "published", note: publication.note, trigger });
    });
  }

  /** Přepočítá a uloží fázi (např. po kroku spuštěném mimo pipeline). */
  sync(n: number) {
    return this.update(n, () => undefined);
  }

  private update(n: number, mutate: (run: PipelineRun, at: string) => void) {
    return this.exclusive(async () => this.write(await this.facts(n), mutate));
  }

  private async write(f: EpisodeFacts, mutate: (run: PipelineRun, at: string) => void): Promise<PipelineView> {
    const at = nowIso(this.ctx);
    const run: PipelineRun = structuredClone(f.run) ?? {
      id: `run-${episodeIdFor(f.episodeNumber)}`,
      episodeNumber: f.episodeNumber,
      episodeId: null,
      roundId: null,
      stage: "draft",
      steps: {},
      failure: null,
      approval: null,
      publication: null,
      history: [],
      createdAt: at,
      updatedAt: at,
    };
    mutate(run, at);
    run.episodeId = f.episode?.id ?? run.episodeId;
    run.roundId = f.round?.id ?? run.roundId;
    const facts = { ...f, run };
    const stage = deriveStage(facts);
    if (stage !== run.stage) event(run, { at, step: null, event: stage === "failed" ? "failed" : "done", note: `Fáze: ${STAGE_LABELS[stage]}`, trigger: null });
    run.stage = stage;
    run.updatedAt = at;
    await this.ctx.repo.commit({ runs: [run] });
    return toView(facts);
  }
}

function attempt(run: PipelineRun, step: PipelineStep) {
  return run.steps[step] ?? { status: "done" as const, attempts: 0, consecutiveFailures: 0, startedAt: null, finishedAt: null, note: null };
}

function event(run: PipelineRun, e: RunEvent) {
  run.history.push(e);
  if (run.history.length > HISTORY_LIMIT) run.history.splice(0, run.history.length - HISTORY_LIMIT);
}

export function toView(f: EpisodeFacts): PipelineView {
  const stage = deriveStage(f);
  const run = f.run;
  const next = nextStep(f);
  const steps: PipelineStepView[] = PIPELINE_STEPS.map((step) => {
    const done = isStepDone(step, f);
    const rec = run?.steps[step];
    let status: PipelineStepView["status"] = done ? "done" : "pending";
    if (!done && rec?.status === "running") status = "running";
    if (!done && run?.failure?.step === step) status = "failed";
    if (!done && step === "approval" && next === "approval") status = "waiting";
    return { step, label: STEP_LABELS[step], done, status, attempts: rec?.attempts ?? 0, note: rec?.note ?? null, at: rec?.finishedAt ?? rec?.startedAt ?? null };
  });
  return {
    episodeNumber: f.episodeNumber,
    episodeId: f.episode?.id ?? null,
    title: f.episode?.title ?? null,
    roundId: f.round?.id ?? null,
    stage,
    stageLabel: stage === "published" && run?.publication?.dryRun ? "Zveřejněno nanečisto (dry-run)" : STAGE_LABELS[stage],
    nextStep: next,
    nextAction: nextAction(f),
    steps,
    failure: stage === "failed" ? (run?.failure ?? null) : null,
    approval: run?.approval ? { ...run.approval, valid: approvalValid(f) || rejectionValid(f) } : null,
    publication: run?.publication ? { ...run.publication, valid: publicationValid(f) } : null,
    packageFingerprint: f.packageFingerprint,
    currentFingerprint: f.currentFingerprint,
    history: (run?.history ?? []).slice(-15),
  };
}
