import { mkdir, open, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AppError } from "../shared/errors";

/**
 * Zámek běhu pipeline mezi procesy (cron, CI, server, ruční `run-pipeline`):
 * soubor vytvořený atomicky (O_EXCL). Zámek mrtvého procesu nebo starší než `staleMinutes`
 * se převezme, takže spadlý běh pipeline neblokuje navždy.
 */
export interface RunLock {
  release(): Promise<void>;
}

interface LockInfo {
  pid: number;
  host: string;
  startedAt: string;
  trigger: string | null;
}

export async function acquireRunLock(dataDir: string, opts: { staleMinutes: number; trigger: string | null }): Promise<RunLock> {
  const file = path.join(dataDir, ".pipeline.lock");
  await mkdir(dataDir, { recursive: true });
  const info: LockInfo = { pid: process.pid, host: os.hostname?.() ?? "?", startedAt: new Date().toISOString(), trigger: opts.trigger };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await open(file, "wx");
      await fh.writeFile(JSON.stringify(info));
      await fh.close();
      return { release: () => rm(file, { force: true }) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const holder = await readLock(file);
      if (holder && !isStale(holder, opts.staleMinutes)) {
        throw new AppError(
          `Pipeline už běží (proces ${holder.pid} na ${holder.host}, od ${holder.startedAt}${holder.trigger ? `, ${holder.trigger}` : ""}). Zkus to později.`,
          409,
          "pipeline_busy",
        );
      }
      await rm(file, { force: true }); // opuštěný zámek
    }
  }
  throw new AppError("Zámek pipeline se nepodařilo získat.", 409, "pipeline_busy");
}

async function readLock(file: string): Promise<LockInfo | null> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as LockInfo;
  } catch {
    return null;
  }
}

function isStale(lock: LockInfo, staleMinutes: number): boolean {
  if (Date.now() - Date.parse(lock.startedAt) > staleMinutes * 60_000) return true;
  // Na stejném stroji poznáme mrtvý proces.
  if (lock.host === (os.hostname?.() ?? "?") && typeof process.kill === "function") {
    try {
      process.kill(lock.pid, 0);
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  return false;
}
