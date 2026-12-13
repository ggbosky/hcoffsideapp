import type { SeriesApp } from "../app";
import { formatRunReport } from "./runner";

export interface SchedulerHandle {
  stop(): void;
}

/**
 * Plánovač serveru:
 *  - PIPELINE_AUTORUN_SEC > 0 → každých N s `run-pipeline` (uzavře prošlé kolo a posune díly
 *    tak daleko, jak to jde bez člověka – u schválení se zastaví),
 *  - jinak jen AUTO_CLOSE_CHECK_SEC → uzavírání kol po termínu (chování z kroku 2).
 * Běhy se nepřekrývají; dlouhý render prostě posune další kontrolu.
 */
export function startScheduler(app: SeriesApp, log: Pick<Console, "log" | "error"> = console): SchedulerHandle | null {
  const { autoRunSec } = app.config.automation;
  const everySec = autoRunSec > 0 ? autoRunSec : app.config.autoCloseCheckSec;
  if (everySec <= 0) return null;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      if (autoRunSec > 0) {
        const report = await app.runPipeline({ closeExpired: true, trigger: "scheduler" });
        const worked = report.closed || report.episodes.some((e) => e.steps.some((s) => s.action !== "skipped" && s.action !== "waiting"));
        if (worked) log.log(`⏰ ${formatRunReport(report)}`);
      } else {
        const result = await app.closeExpiredRound({ trigger: "scheduler" });
        if (result) {
          log.log(`⏰ Kolo ${result.closedRound.id} vypršelo → ${result.evaluation.outcome}, díl ${result.episode.id}, nové kolo ${result.nextRound.id}`);
        }
      }
    } catch (err) {
      // pipeline_busy = běží jiný proces (cron, CI, ruční běh) – to není chyba
      if ((err as { code?: string }).code !== "pipeline_busy") log.error("⏰ Plánovaný běh selhal:", (err as Error).message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, everySec * 1000);
  timer.unref?.();
  return { stop: () => clearInterval(timer) };
}
