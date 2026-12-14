import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { PipelineRun } from "../src/domain";
import { claudePrice, formatEpisodeReport, stepTimings, tokenCost } from "../src/reporting";
import { createTestApp, SEED_ROUND } from "./helpers";

describe("přehled dílu: náklady, časy kroků, hlasování a milníky", () => {
  it("ceník: přesný model i prefix, cena tokenů", async () => {
    const { app } = await createTestApp();
    const costs = app.config.production.costs;
    const p = claudePrice(costs, "claude-opus-5-5")!;
    expect(p).toEqual(costs.claude.prices["claude-opus-5-5"]);
    expect(claudePrice(costs, "claude-opus-5-5-experimental")).toEqual(p);
    expect(claudePrice(costs, "neznamy-model")).toBeNull();
    expect(tokenCost(p, 1_000_000, 1_000_000)).toBeCloseTo(p.inputPerMTok + p.outputPerMTok, 6);
    expect(tokenCost(null, 1, 1)).toBeNull();
  });

  it("časy kroků z historie běhu (started → done/failed, opakované pokusy)", () => {
    const at = (s: number) => new Date(Date.UTC(2026, 11, 10, 12, 0, s)).toISOString();
    const run = {
      steps: { audio: { status: "done", attempts: 2, consecutiveFailures: 0, startedAt: at(10), finishedAt: at(25), note: null } },
      approval: { status: "approved", by: "Redakce", note: null, at: at(40), packageFingerprint: "x" },
      history: [
        { at: at(0), step: "audio", event: "started", note: "", trigger: "cli" },
        { at: at(4), step: "audio", event: "failed", note: "", trigger: "cli" },
        { at: at(10), step: "audio", event: "started", note: "", trigger: "cli" },
        { at: at(25), step: "audio", event: "done", note: "", trigger: "cli" },
      ],
    } as unknown as PipelineRun;
    const t = stepTimings(run);
    const audio = t.steps.find((s) => s.step === "audio")!;
    expect(audio).toMatchObject({ status: "done", attempts: 2, totalSec: 19, lastSec: 15 });
    expect(t.steps.find((s) => s.step === "approval")).toMatchObject({ status: "done", note: "schválil Redakce" });
    expect(t.workSec).toBe(19);
    expect(t.wallSec).toBe(25);
    expect(stepTimings(null).steps.every((s) => s.status === "pending")).toBe(true);
  });

  it("report dílu po namluvení, importu interakcí a balíčku (bez videa)", async () => {
    const { app, dir } = await createTestApp();
    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 3 });
    await app.ingestManual({ source: "instagram", interactions: { like: 40 }, votes: { B: 6 } });
    await app.closeRoundAndGenerate();
    await app.generateEpisodeAudio("ep-002");
    const next = (await app.ctx.repo.getWorld()).activeRoundId!;
    await app.ingestManual({ source: "youtube", roundId: next, interactions: { like: 100 }, votes: { A: 10 } });

    const { report, path: file } = await app.writeEpisodeReport("ep-002");
    expect(existsSync(file)).toBe(true);
    expect(existsSync(file.replace(/\.json$/, ".md"))).toBe(true);
    expect(file).toBe(path.join(dir, "output", "episodes", "ep-002", "report.json"));

    // náklady: 4 položky; šablona = 0 tokenů, mock TTS = 0, render zatím ne
    expect(report.costs.lines.map((l) => l.item)).toEqual(["claude", "tts", "images", "render"]);
    const claude = report.costs.lines[0]!;
    expect(claude.actual).toEqual({ quantity: 0, cost: 0 });
    expect(claude.estimated.cost!).toBeGreaterThan(0); // odhad, kolik by stál scénář modelem
    const tts = report.costs.lines[1]!;
    expect(tts.provider).toBe("mock");
    expect(tts.actual!.quantity).toBeGreaterThan(1000);
    expect(Math.abs(tts.actual!.quantity - tts.estimated.quantity) / tts.estimated.quantity).toBeLessThan(0.05);
    expect(report.costs.lines[3]!.actual).toBeNull();
    expect(report.costs.complete).toBe(false);

    // časy kroků
    const step = (s: string) => report.steps.find((x) => x.step === s)!;
    expect(step("script").status).toBe("done");
    expect(step("audio")).toMatchObject({ status: "done", attempts: 1 });
    expect(step("video").status).toBe("pending");

    // hlasování: kolo, ze kterého díl vznikl, i navazující kolo s externími zdroji
    expect(report.voting.map((v) => v.role)).toEqual(["basis", "next"]);
    const [basis, nextRound] = report.voting;
    expect(basis!.result).toMatchObject({ winnerOptionId: "B" });
    expect(basis!.external[0]).toMatchObject({ source: "instagram", votes: 6, interactions: { like: 40 } });
    expect(basis!.externalVotes).toBe(6);
    expect(nextRound!.status).toBe("open");
    expect(nextRound!.external[0]).toMatchObject({ source: "youtube", votes: 10 });
    expect(report.treasury.entries.some((e) => e.reason.includes("YouTube"))).toBe(true);

    // tempo (změřené z audia) a Markdown
    expect(report.pacing).toMatchObject({ measured: true, status: "pass" });
    const md = formatEpisodeReport(report);
    for (const h of ["## Náklady", "## Časy kroků", "## Tempo a délka", "## Hlasování", "## Kasa a milníky", "Instagram", "YouTube"]) expect(md).toContain(h);
    expect(await readFile(file.replace(/\.json$/, ".md"), "utf8")).toBe(md);

    // balíček report automaticky obnoví (časy kroků i klipy z výběru)
    await app.preparePublication("ep-002").catch(() => undefined); // bez videa selže – report se nepíše
    expect(JSON.parse(await readFile(file, "utf8")).generatedAt).toBe(report.generatedAt);
  });
});
