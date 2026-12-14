"use strict";
// `node:util` – jen promisify pro callbackové API (execFile).
export function promisify(fn: (...args: any[]) => unknown) {
  return (...args: unknown[]) =>
    new Promise((resolve, reject) => {
      fn(...args, (err: Error | null, stdout?: unknown, stderr?: unknown) => (err ? reject(err) : resolve({ stdout, stderr })));
    });
}
export default { promisify };
