import { describe, expect, it } from "vitest";
import { buildAnalyticsReport, computeRoundMetrics, deriveInterventions, formatAnalyticsReport, readAnalytics } from "../src/analytics";
import type { PipelineRun } from "../src/domain";
import { createTestApp, makeRound, SEED_ROUND } from "./helpers";

describe("analytika – metriky kol", () => {
  it("hlasy, váhy, podíly možností a vítěz", () => {
    const round = makeRound([
      ["A", 1],
      ["A", 3],
      ["B", 2],
    ]);
    const m = computeRoundMetrics(round, { sourceEpisodeId: "ep-001", now: round.openedAt });
    expect(m).toMatchObject({ roundId: "round-test", status: "open", sourceEpisodeId: "ep-001", voters: 3, totalWeight: 6 });
    expect(m.votes).toEqual({ app: 3, external: 0, total: 3 });
    expect(m.options.map((o) => [o.optionId, o.votes, Math.round(o.share * 100)])).toEqual([
      ["A", 2, 67],
      ["B", 1, 33],
    ]);
  });

  it("opakování po chybě a zamítnutí balíčku se odvodí z historie běhu (automatika se nepočítá)", () => {
    const at = "2026-12-10T12:00:00.000Z";
    const ev = (step: string, event: string, trigger: string, note = "") => ({ at, step, event, note, trigger });
    const run = {
      id: "run-ep-002",
      episodeNumber: 2,
      episodeId: "ep-002",
      roundId: SEED_ROUND,
      history: [
        ev("audio", "started", "cli"),
        ev("audio", "failed", "cli", "TTS timeout"),
        ev("audio", "started", "ui"), // člověk to pustil znovu → zásah
        ev("audio", "done", "ui"),
        ev("render", "started", "scheduler"),
        ev("render", "failed", "scheduler"),
        ev("render", "started", "scheduler"), // automatické opakování → není zásah
        ev("render", "done", "scheduler"),
        ev("approval", "rejected", "ui", "editor: špatný náhled"),
      ],
    } as unknown as PipelineRun;
    const kinds = deriveInterventions(run, "ep-002").map((i) => [i.kind, i.area, i.derived]);
    expect(kinds).toEqual([
      ["retry", "audio", true],
      ["rejection", "approval", true],
    ]);
  });
});

describe("analytika – záznam metrik epizody (aplikace)", () => {
  it("po uzavření kola: metriky dílu, kola, zásahy a přehled zapojení", async () => {
    const { app, dir } = await createTestApp();
    const idea = await app.createCommunityEvent({ kind: "idea", title: "Rolba dostane jméno", source: { type: "viewer", by: "zuzka" } });
    await app.moderateCommunityEvent(idea.id, { approve: true, by: "editor" });
    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 });
    await app.castVote(SEED_ROUND, { voterId: "druhy", optionId: "A" });
    await app.recordInteraction(SEED_ROUND, { userId: "fanousek", type: "like" });
    await app.ingestManual({ source: "instagram", roundId: SEED_ROUND, votes: { A: 4 }, interactions: { comment: 3 } });
    const { episode, nextRound } = await app.closeRoundAndGenerate();

    // Uzavření kola zapsalo metriky automaticky.
    const stored = await readAnalytics(dir);
    const ep = stored.episodes.find((e) => e.episodeId === episode.id)!;
    expect(ep).toMatchObject({
      episodeNumber: 2,
      fromRoundId: SEED_ROUND,
      winnerLabel: episode.basedOn.winningLabel,
      outcome: episode.basedOn.outcome,
      generator: { mode: "template" },
      community: { events: 2, incorporated: 2 }, // nápad + seed milník „Křest nových dresů“
      durationSource: "estimate",
      response: { roundId: nextRound.id, closed: false },
      removedAt: null,
    });
    expect(ep.durationSec).toBeGreaterThan(0);
    expect(ep.targetSec).toBeGreaterThan(0);
    expect(ep.community.libraryItems).toBeGreaterThan(0);

    const round = stored.rounds.find((r) => r.roundId === SEED_ROUND)!;
    expect(round).toMatchObject({ status: "closed", votes: { app: 5, external: 4, total: 9 } }); // seed kolo má 3 hlasy předem
    expect(round.winner?.optionId).toBe(episode.basedOn.winningOptionId);
    expect(round.actions).toBeGreaterThanOrEqual(9 + 1 + 3);
    expect(round.interactions).toMatchObject({ like: 1, comment: 3 });
    expect(stored.rounds.some((r) => r.roundId === nextRound.id && r.sourceEpisodeId === episode.id)).toBe(true);

    // Ruční zásahy: moderace + ruční import.
    expect(stored.interventions.map((i) => [i.kind, i.area])).toEqual([
      ["community_moderation", "community"],
      ["manual_ingest", "voting"],
    ]);

    const report = await app.analyticsReport();
    expect(report.totals).toMatchObject({ episodes: 1, roundsClosed: 1, votes: 9, interventions: 2, communityUsed: 2 });
    expect(report.topRounds[0]).toMatchObject({ roundId: SEED_ROUND });
    // Nejvíc hlasů měla A, ale vyhrála B (posílení bodů) – report to ukáže.
    expect(report.topOptions.map((o) => [o.label, o.votes, o.won])).toEqual([
      ["Udržet Ivana a zaplatit mu odměnu", 7, false],
      ["Prodat Ivana Zlatému Puku", 2, true],
    ]);
    expect(report.interventionsByArea.map((a) => a.area).sort()).toEqual(["community", "voting"]);
    expect(report.community.incorporationRate).toBe(1);
    expect(report.insights.length).toBeGreaterThan(0);
    const md = formatAnalyticsReport(report);
    expect(md).toContain("# ");
    expect(md).toContain(episode.title);
  });

  it("návrat na zálohu: díl z analytiky nezmizí (removedAt) a návrat se zapíše jako zásah", async () => {
    const { app, dir } = await createTestApp();
    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 });
    await app.closeRoundAndGenerate();
    const snap = (await app.listSnapshots()).find((s) => s.reason === "before_close")!;
    await app.rollback(snap.id, { force: true });

    const stored = await readAnalytics(dir);
    expect(stored.episodes.find((e) => e.episodeId === "ep-002")?.removedAt).not.toBeNull();
    expect(stored.interventions.at(-1)).toMatchObject({ kind: "rollback", area: "world" });

    const report = buildAnalyticsReport({ rounds: stored.rounds, episodes: stored.episodes, interventions: stored.interventions, community: { events: [], libraryUsage: [] }, now: stored.updatedAt! });
    expect(report.totals.episodes).toBe(0);
    expect(report.episodes.find((e) => e.episodeId === "ep-002")?.removed).toBe(true);

    // Reset dat analytiku zachová.
    await app.reset({ force: true });
    expect((await readAnalytics(dir)).episodes.some((e) => e.episodeId === "ep-002")).toBe(true);
  });
});
