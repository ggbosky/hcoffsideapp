"use strict";
// Globály, které Node kód očekává (vkládá je esbuild přes `inject`).
import { Buffer } from "buffer";

export { Buffer };

export const process = {
  env: {} as Record<string, string | undefined>,
  pid: 1,
  platform: "browser",
  argv: [] as string[],
  cwd: () => "/app",
  loadEnvFile: () => undefined,
  emitWarning: () => undefined,
  nextTick: (fn: (...a: unknown[]) => void, ...args: unknown[]) => queueMicrotask(() => fn(...args)),
};
