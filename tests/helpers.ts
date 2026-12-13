import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SeriesApp } from "../src/app";
import { loadConfig, type AppConfig } from "../src/config";
import { TemplateScriptGenerator, type ScriptGenerator } from "../src/script-generator";

export const SEED_DIR = path.resolve("data/seed");

/** Testovací instance aplikace nad dočasným adresářem, s pevnými hodinami a offline generátorem. */
export async function createTestApp(opts: { generator?: ScriptGenerator; config?: Partial<AppConfig> } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hc-offside-test-"));
  let time = Date.parse("2026-12-10T12:00:00.000Z");
  const config: AppConfig = {
    ...loadConfig({}),
    dataDir: dir,
    seedDir: SEED_DIR,
    outputDir: path.join(dir, "output"),
    ...opts.config,
  };
  const app = new SeriesApp({
    config,
    clock: () => new Date((time += 1000)), // každé volání posune čas o 1 s
    generator: opts.generator ?? new TemplateScriptGenerator(),
  });
  await app.init();
  return { app, dir };
}
