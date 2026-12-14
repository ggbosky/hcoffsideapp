"use strict";
// V prohlížeči nejde spouštět programy (ffprobe, ffmpeg) – volání skončí jako „nenalezeno“.
type Callback = (err: Error | null, stdout?: string, stderr?: string) => void;

export function execFile(file: string, ...rest: unknown[]) {
  const cb = rest.find((a) => typeof a === "function") as Callback | undefined;
  const err = Object.assign(new Error(`spawn ${file} ENOENT (v prohlížeči nelze spouštět programy)`), { code: "ENOENT" });
  queueMicrotask(() => cb?.(err));
  return { kill() {}, on() {} };
}

export const spawn = () => {
  throw Object.assign(new Error("spawn ENOENT (v prohlížeči nelze spouštět programy)"), { code: "ENOENT" });
};

export default { execFile, spawn };
