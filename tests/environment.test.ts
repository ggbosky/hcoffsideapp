import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SeriesApp } from "../src/app";
import { loadConfig } from "../src/config";
import { envNameFrom } from "../src/environment";
import { TemplateScriptGenerator } from "../src/script-generator";
import { createTestApp, SEED_DIR } from "./helpers";

describe("prostředí dev / test / staging / prod", () => {
  it("APP_ENV a aliasy; neznámá hodnota = chyba", () => {
    expect(envNameFrom(undefined)).toBe("dev");
    expect(envNameFrom("production")).toBe("prod");
    expect(envNameFrom("CI")).toBe("test");
    expect(() => envNameFrom("qa")).toThrow(/APP_ENV/);
  });

  it("každé prostředí má vlastní výchozí datovou složku; DATA_DIR má přednost", () => {
    expect(loadConfig({}).dataDir).toBe(path.resolve("data/runtime"));
    expect(loadConfig({ APP_ENV: "staging" }).dataDir).toBe(path.resolve("data/staging"));
    expect(loadConfig({ APP_ENV: "prod" }).dataDir).toBe(path.resolve("data/prod"));
    expect(loadConfig({ APP_ENV: "prod" }).outputDir).toBe(path.resolve("data/prod/output"));
    expect(loadConfig({ APP_ENV: "test", DATA_DIR: "/tmp/x" }).dataDir).toBe("/tmp/x");
  });

  it("test = vždy offline (šablona, mock hlasy, knihovna obrázků), i s klíči v prostředí", () => {
    const c = loadConfig({ APP_ENV: "test", SCRIPT_GENERATOR: "claude", TTS_PROVIDER: "elevenlabs", IMAGE_PROVIDER: "openai", ANTHROPIC_API_KEY: "x" });
    expect(c.scriptGenerator).toBe("template");
    expect(c.tts.provider).toBe("mock");
    expect(c.images.provider).toBe("local");
    expect(c.environment.notes).toHaveLength(3);
  });

  it("živá publikace (DRY_RUN=false) jen v prod", () => {
    expect(() => loadConfig({ APP_ENV: "staging", DRY_RUN: "false" })).toThrow(/není v prostředí „staging“ povolená/);
    expect(() => loadConfig({ DRY_RUN: "false" })).toThrow(/„dev“/);
    expect(loadConfig({ APP_ENV: "prod", DRY_RUN: "false" }).publish.dryRun).toBe(false);
  });

  it("rozpočet: násobek profilu a přepis z proměnných", () => {
    expect(loadConfig({ APP_ENV: "prod" }).operations.budget.daily.totalUsd).toBe(10);
    expect(loadConfig({}).operations.budget.daily.totalUsd).toBe(5); // dev × 0.5
    const c = loadConfig({ BUDGET_DAILY_USD: "2", BUDGET_EPISODE_USD: "none", BUDGET_MODE: "block", QUALITY_GATE: "warn", SNAPSHOTS: "false" });
    expect(c.operations.budget).toMatchObject({ mode: "block", daily: { totalUsd: 2 }, perEpisode: { totalUsd: null } });
    expect(c.operations.qualityGate.enforce).toBe("warn");
    expect(c.operations.snapshots.enabled).toBe(false);
  });

  it("datová složka patří jednomu prostředí – jiné nad ní nespustí (ochrana ostrých dat)", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hc-offside-env-"));
    const make = (APP_ENV: string) =>
      new SeriesApp({ config: { ...loadConfig({ APP_ENV, DATA_DIR: dir, IMAGE_PROVIDER: "local" }), seedDir: SEED_DIR }, generator: new TemplateScriptGenerator() });
    await make("prod").init();
    expect(JSON.parse(await readFile(path.join(dir, ".environment.json"), "utf8"))).toMatchObject({ environment: "prod" });
    await expect(make("staging").init()).rejects.toMatchObject({ code: "environment_mismatch" });
    await expect(make("prod").init()).resolves.toBeUndefined();
  });

  it("prod: reset dat jen s --force (a předtím záloha)", async () => {
    const base = loadConfig({ APP_ENV: "prod", IMAGE_PROVIDER: "local" });
    const { app } = await createTestApp({ config: { environment: base.environment } });
    await expect(app.reset()).rejects.toMatchObject({ code: "reset_forbidden" });
    await app.reset({ force: true });
    expect((await app.listSnapshots())[0]?.reason).toBe("before_reset");
  });

  it("stav prostředí je v /api/state (snapshot) pro dashboard", async () => {
    const { app } = await createTestApp();
    const s = await app.snapshot();
    expect(s.environment).toMatchObject({ name: "dev", label: "Vývoj", allowLivePublish: false });
    expect(s.budget).toMatchObject({ mode: "fallback", currency: "USD", spent: 0, cap: 5 });
    expect(s.snapshots).toMatchObject({ enabled: true, count: 0, latest: null });
    expect(s.qualityGate).toBe("block");
  });
});
