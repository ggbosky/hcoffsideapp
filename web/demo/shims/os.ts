"use strict";
// `node:os` – v prohlížeči jen to, co aplikace potřebuje (počet jader pro souběžný render).
const cores = () => (typeof navigator !== "undefined" && navigator.hardwareConcurrency) || 1;
export const availableParallelism = cores;
export const cpus = () => Array.from({ length: cores() }, () => ({ model: "browser", speed: 0 }));
export const tmpdir = () => "/tmp";
export const platform = () => "browser";
export const EOL = "\n";
export const hostname = () => "browser";
export default { availableParallelism, cpus, tmpdir, platform, EOL, hostname };
