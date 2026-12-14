import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { OperationsConfig } from "../src/operations-config";
import { createTestApp, SEED_ROUND } from "./helpers";

const base = loadConfig({ IMAGE_PROVIDER: "local" });
const ops = (patch: (o: OperationsConfig) => void): OperationsConfig => {
  const o = structuredClone(base.operations);
  patch(o);
  return o;
};

describe("zálohy stavu světa a návrat zpět (rollback)", () => {
  it("před uzavřením kola vznikne záloha; rollback vrátí kolo, kasu i hlasy a díl odstraní (výstupy stranou)", async () => {
    const { app, dir } = await createTestApp();
    await app.castVote(SEED_ROUND, { voterId: "fan", optionId: "B", boost: 3 });
    const before = await app.ctx.repo.exportState();
    const closed = await app.closeRoundAndGenerate();
    await app.generateEpisodeAudio(closed.episode.id); // výstupy v OUTPUT_DIR/episodes/ep-001

    const list = await app.listSnapshots();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ reason: "before_close", summary: { episodes: 0, activeRoundId: SEED_ROUND, activeRoundStatus: "open" } });

    const preview = await app.previewRollback("latest");
    expect(preview.diff).toMatchObject({ episodesRemoved: ["ep-001"], roundsReopened: [SEED_ROUND], roundsRemoved: [closed.nextRound.id], identical: false });

    const r = await app.rollback("latest");
    expect(r.safety?.reason).toBe("before_rollback");
    expect(r.movedOutputs).toEqual([{ episodeId: "ep-001", to: expect.stringMatching(/^rolled-back\/.+\/ep-001$/) }]);
    expect(existsSync(path.join(dir, "output", "episodes", "ep-001"))).toBe(false);
    expect(existsSync(path.join(dir, "output", r.movedOutputs[0]!.to, "audio-manifest.json"))).toBe(true);

    const after = await app.ctx.repo.exportState();
    expect(after.episodes).toEqual([]);
    expect(after.world).toEqual(before.world);
    expect(after.rounds.find((x) => x.id === SEED_ROUND)?.status).toBe("open");
    expect(after.rounds.find((x) => x.id === SEED_ROUND)?.votes).toEqual(before.rounds.find((x) => x.id === SEED_ROUND)?.votes);
    expect(after.rounds.some((x) => x.id === closed.nextRound.id)).toBe(false);
    expect((await app.pipelineStatus()).runs.map((v) => v.stage)).toEqual(["draft"]);

    // … a zpět: bezpečnostní záloha vrátí díl i nové kolo
    await app.rollback(r.safety!.id);
    const again = await app.ctx.repo.exportState();
    expect(again.episodes.map((e) => e.id)).toEqual(["ep-001"]);
    expect(again.world.activeRoundId).toBe(closed.nextRound.id);
  });

  it("kolo, kterému mezitím vypršel čas, dostane po návratu nový termín (plánovač ho hned neuzavře)", async () => {
    const { app, clock } = await createTestApp();
    await app.createSnapshot({ note: "před testem" });
    const round = await app.getRound(SEED_ROUND);
    clock.now = Date.parse(round.closesAt) + 3_600_000;
    await app.closeExpiredRound();
    const r = await app.rollback("previous"); // nejnovější je záloha před uzavřením, předposlední ta ruční
    expect(r.snapshot.reason).toBe("manual");
    expect(r.extendedRound?.id).toBe(SEED_ROUND);
    expect(Date.parse(r.extendedRound!.closesAt)).toBeGreaterThan(clock.now);
    expect(await app.closeExpiredRound()).toBeNull();
  });

  it("naostro zveřejněný díl: rollback bez --force odmítne", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const runs = await app.ctx.repo.listRuns();
    const run = runs.find((x) => x.episodeNumber === 1)!;
    await app.ctx.repo.commit({
      runs: [{ ...run, publication: { publisher: "youtube", dryRun: false, at: new Date().toISOString(), packageFingerprint: "x", url: "https://youtu.be/x", externalId: "x", receiptPath: null, note: "" } }],
    });
    await expect(app.rollback("latest")).rejects.toMatchObject({ code: "rollback_published" });
    expect((await app.ctx.repo.listEpisodes()).length).toBe(1);
    const forced = await app.rollback("latest", { force: true });
    expect(forced.diff.livePublished).toEqual(["ep-001"]);
    expect(await app.ctx.repo.listEpisodes()).toEqual([]);
  });

  it("poškozená záloha se neobnoví; prune ponechá N automatických, ruční zůstanou", async () => {
    const { app, dir } = await createTestApp({ config: { operations: ops((o) => (o.snapshots.keep = 2)) } });
    const manual = await app.createSnapshot({ note: "ruční" });
    for (let i = 0; i < 4; i++) {
      await app.closeRoundAndGenerate();
    }
    const list = await app.listSnapshots();
    expect(list.filter((m) => m.reason === "before_close")).toHaveLength(2);
    expect(list.some((m) => m.id === manual.id)).toBe(true);

    const file = path.join(dir, "snapshots", `${manual.id}.json`);
    const data = JSON.parse(await readFile(file, "utf8"));
    data.state.world.treasury.balance += 1000;
    await writeFile(file, JSON.stringify(data));
    await expect(app.rollback(manual.id)).rejects.toMatchObject({ code: "snapshot_corrupted" });
    expect((await app.ctx.repo.listEpisodes()).length).toBe(4);
  });

  it("reset: předtím záloha; zálohy, evidence rozpočtu a značka prostředí reset přežijí", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    await writeFile(path.join(dir, "budget-ledger.json"), JSON.stringify({ version: 1, currency: "USD", entries: [], decisions: [] }));
    await app.reset();
    const entries = await readdir(dir);
    expect(entries).toEqual(expect.arrayContaining([".environment.json", "snapshots", "budget-ledger.json", "world.json"]));
    expect((await app.listSnapshots()).map((m) => m.reason)).toEqual(["before_reset", "before_close"]);
    expect(await app.ctx.repo.listEpisodes()).toEqual([]);
    // reset jde vrátit
    await app.rollback("latest");
    expect((await app.ctx.repo.listEpisodes()).map((e) => e.id)).toEqual(["ep-001"]);
  });

  it("vypnuté zálohy (SNAPSHOTS=false) se nevytváří", async () => {
    const { app } = await createTestApp({ config: { operations: ops((o) => (o.snapshots.enabled = false)) } });
    await app.closeRoundAndGenerate();
    expect(await app.listSnapshots()).toEqual([]);
  });
});
