import type { PipelineStage, PipelineStep } from "../domain";
import { PipelineStageSchema } from "../domain";
import type { RunStore } from "./run-store";
import { deriveStage, isStepDone, STAGE_LABELS, STEP_LABELS } from "./state";

/** Kroky, které lze vynutit znovu (přegenerovat i když jsou hotové). */
export const FORCEABLE_STEPS = ["audio", "video", "package", "publish"] as const;
export type ForceableStep = (typeof FORCEABLE_STEPS)[number];

export interface RunOptions {
  /** Jen tento díl (jinak všechny rozpracované). */
  episodeId?: string;
  /** Nejdřív uzavřít kolo, kterému vypršel čas (plánovač / cron). */
  closeExpired?: boolean;
  /** Uzavřít aktivní kolo hned (bez ohledu na termín). */
  closeNow?: boolean;
  /** Zastavit, jakmile díl dosáhne této fáze (např. video_ready). */
  until?: PipelineStage;
  /** Přegenerovat i hotové kroky (a tím i vše za nimi). */
  force?: ForceableStep[];
  /** Ruční opakování – ignoruje limit automatických pokusů. */
  retry?: boolean;
  /** Kdo běh spustil (zapisuje se do historie): cli | ui | scheduler | ci. */
  trigger: string;
}

export interface StepReport {
  step: PipelineStep;
  action: "done" | "skipped" | "failed" | "waiting" | "blocked" | "stopped";
  note: string;
  seconds: number | null;
}

export interface EpisodeRunReport {
  episodeNumber: number;
  episodeId: string | null;
  before: PipelineStage;
  after: PipelineStage;
  steps: StepReport[];
  error: string | null;
}

export interface RunReport {
  startedAt: string;
  finishedAt: string;
  mode: "dry-run" | "live";
  trigger: string;
  closed: { roundId: string; episodeId: string } | null;
  episodes: EpisodeRunReport[];
  /** false = některý krok selhal (CI má skončit chybou). */
  ok: boolean;
}

/** Operace aplikace, které runner volá. Každá si sama zapisuje stav kroku (RunStore). */
export interface RunnerDeps {
  store: RunStore;
  dryRun: boolean;
  maxAttempts: number;
  episodeNumberOf(episodeId: string): Promise<number>;
  closeRound(opts: { onlyExpired: boolean; trigger: string }): Promise<{ roundId: string; episodeId: string; episodeNumber: number } | null>;
  run(step: Exclude<PipelineStep, "close_voting" | "script" | "approval">, episodeId: string, trigger: string): Promise<string>;
  /**
   * Jde krok v tomhle prostředí vůbec spustit? Vrací důvod, proč ne (např. chybí FFmpeg, ukázka v prohlížeči),
   * jinak null. Nedostupný nástroj není chyba dílu: krok se nezapíše jako selhaný a nepočítá se do pokusů.
   */
  unavailable?(step: Exclude<PipelineStep, "close_voting" | "script" | "approval">): Promise<string | null>;
}

const STAGE_ORDER: PipelineStage[] = PipelineStageSchema.options.filter((s) => s !== "failed");
const reached = (stage: PipelineStage, target: PipelineStage) => stage !== "failed" && STAGE_ORDER.indexOf(stage) >= STAGE_ORDER.indexOf(target);
const AUTOMATIC = new Set(["scheduler", "ci", "cron"]);

/**
 * `run-pipeline`: posune díly tak daleko, jak to jde bez člověka.
 *
 *  - hotové kroky se přeskočí (idempotence) – opakovaný běh nic zbytečně nepřegeneruje,
 *  - selhaný krok se při dalším běhu zopakuje (automaticky max. `maxAttempts`×, ručně `retry` vždy),
 *    hotové části zůstanou,
 *  - schválení zastaví běh (čeká na člověka), publikace jde přes DryRunPublisher, dokud není DRY_RUN=false,
 *  - `force` přegeneruje zvolené kroky i když jsou hotové (plné přegenerování = audio + video + balíček).
 */
export async function runPipeline(deps: RunnerDeps, opts: RunOptions): Promise<RunReport> {
  const startedAt = new Date().toISOString();
  const report: RunReport = { startedAt, finishedAt: startedAt, mode: deps.dryRun ? "dry-run" : "live", trigger: opts.trigger, closed: null, episodes: [], ok: true };
  const force = new Set<PipelineStep>(opts.force ?? []);

  // 1) Uzavření kola → scénář nového dílu
  if (!opts.episodeId && (opts.closeExpired || opts.closeNow)) {
    try {
      const closed = await deps.closeRound({ onlyExpired: !opts.closeNow, trigger: opts.trigger });
      if (closed) report.closed = { roundId: closed.roundId, episodeId: closed.episodeId };
    } catch (err) {
      report.ok = false;
      report.episodes.push({
        episodeNumber: 0,
        episodeId: null,
        before: "draft",
        after: "failed",
        steps: [{ step: "script", action: "failed", note: (err as Error).message, seconds: null }],
        error: (err as Error).message,
      });
    }
  }

  // 2) Rozpracované díly
  const numbers = opts.episodeId ? [await deps.episodeNumberOf(opts.episodeId)] : await deps.store.episodeNumbers();
  for (const n of numbers) {
    const f0 = await deps.store.facts(n);
    if (!f0.episode) continue; // díl, o kterém se teprve hlasuje
    const before = deriveStage(f0);
    if (before === "published" && !opts.episodeId && force.size === 0) continue;
    const ep: EpisodeRunReport = { episodeNumber: n, episodeId: f0.episode.id, before, after: before, steps: [], error: null };
    report.episodes.push(ep);

    for (const step of ["audio", "video", "package", "approval", "publish"] as const) {
      const f = await deps.store.facts(n);
      const stage = deriveStage(f);
      if (opts.until && reached(stage === "failed" ? stageBeforeFailure(f) : stage, opts.until)) {
        ep.steps.push({ step, action: "stopped", note: `Dosaženo „${STAGE_LABELS[opts.until]}“ (--until).`, seconds: null });
        break;
      }
      if (isStepDone(step, f) && !force.has(step)) {
        ep.steps.push({ step, action: "skipped", note: "už hotovo", seconds: null });
        continue;
      }
      if (step === "approval") {
        ep.steps.push({ step, action: "waiting", note: f.run?.approval?.status === "rejected" ? "zamítnuto – čeká na opravu" : "čeká na schválení člověkem", seconds: null });
        break;
      }
      const rec = f.run?.steps[step];
      if (!opts.retry && AUTOMATIC.has(opts.trigger) && rec && rec.consecutiveFailures >= deps.maxAttempts) {
        ep.steps.push({ step, action: "blocked", note: `${rec.consecutiveFailures}× selhalo – automaticky se už neopakuje, spusť: npm run cli -- retry ${f.episode!.id}`, seconds: null });
        report.ok = false;
        break;
      }
      const missing = (await deps.unavailable?.(step)) ?? null;
      if (missing) {
        ep.steps.push({ step, action: "blocked", note: missing, seconds: null });
        // Plánovač / CI má na chybějící nástroj upozornit (exit code); ruční spuštění v UI to jen vysvětlí.
        if (AUTOMATIC.has(opts.trigger)) report.ok = false;
        break;
      }
      const t0 = Date.now();
      try {
        const note = await deps.run(step, f.episode!.id, opts.trigger);
        force.delete(step);
        ep.steps.push({ step, action: "done", note, seconds: Math.round((Date.now() - t0) / 100) / 10 });
      } catch (err) {
        ep.steps.push({ step, action: "failed", note: (err as Error).message, seconds: Math.round((Date.now() - t0) / 100) / 10 });
        ep.error = `${STEP_LABELS[step]}: ${(err as Error).message}`;
        report.ok = false;
        break;
      }
    }
    ep.after = deriveStage(await deps.store.facts(n));
  }
  report.finishedAt = new Date().toISOString();
  return report;
}

function stageBeforeFailure(f: Parameters<typeof deriveStage>[0]): PipelineStage {
  return deriveStage({ ...f, run: f.run ? { ...f.run, failure: null } : null });
}

/** Textové shrnutí běhu (CLI, GitHub Actions job summary). */
export function formatRunReport(r: RunReport, markdown = false): string {
  const icon: Record<StepReport["action"], string> = { done: "✅", skipped: "⏭", failed: "❌", waiting: "⏸", blocked: "⛔", stopped: "⏹" };
  const lines: string[] = [];
  const h = (t: string) => lines.push(markdown ? `### ${t}` : t);
  h(`Pipeline (${r.mode === "dry-run" ? "DRY-RUN – nic se nenahrává" : "ŽIVÝ režim"}, spustil: ${r.trigger}) – ${r.ok ? "OK" : "s chybou"}`);
  if (r.closed) lines.push(`${markdown ? "- " : "  "}🗳 Uzavřeno kolo ${r.closed.roundId} → díl ${r.closed.episodeId}`);
  if (!r.episodes.length) lines.push(`${markdown ? "- " : "  "}Nic k práci – všechny díly jsou hotové nebo čekají na hlasování.`);
  for (const e of r.episodes) {
    lines.push(`${markdown ? "- **" : "  "}${e.episodeId ?? "nový díl"}${markdown ? "**" : ""}: ${STAGE_LABELS[e.before]} → ${STAGE_LABELS[e.after]}`);
    for (const s of e.steps) {
      if (s.action === "skipped" && !markdown) continue;
      lines.push(`${markdown ? "  - " : "     "}${icon[s.action]} ${STEP_LABELS[s.step]}: ${s.note}${s.seconds !== null ? ` (${s.seconds} s)` : ""}`);
    }
  }
  return lines.join("\n");
}
