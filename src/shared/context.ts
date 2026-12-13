import type { AppConfig } from "../config";
import type { Repository } from "../storage/repository";

export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

/** Závislosti sdílené doménovými službami – usnadňuje testy (vlastní hodiny, dočasné úložiště). */
export interface ServiceContext {
  repo: Repository;
  config: AppConfig;
  clock: Clock;
}

export const nowIso = (ctx: Pick<ServiceContext, "clock">) => ctx.clock().toISOString();
