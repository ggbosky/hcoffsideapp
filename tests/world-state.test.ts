import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { WorldStateSchema } from "../src/domain";
import { postToTreasury } from "../src/economy";
import { evaluateRound } from "../src/voting";
import { applyEvaluation, completeEpisode, nextMilestone, unlockMilestones, updateMilestones } from "../src/world-state";
import { makeRound, withBalance } from "./helpers";

const seedWorld = async () => WorldStateSchema.parse(JSON.parse(await readFile("data/seed/world.json", "utf8")));
const meta = { at: "2026-12-10T12:00:00.000Z", episode: 2, refId: "r1" };

describe("world-state", () => {
  it("updateMilestones odemyká prahové milníky podle totalRaised (ne zůstatku)", async () => {
    let world = postToTreasury(await seedWorld(), { ...meta, delta: 100, kind: "contribution", reason: "+" }); // raised 220
    world = postToTreasury(world, { ...meta, delta: -200, kind: "cost", reason: "-" }); // balance 20
    const { world: next, reached } = updateMilestones(world, meta.at);
    expect(reached.map((m) => m.id)).toEqual(["nove-dresy"]);
    expect(next.flags.nove_dresy).toBe(true);
    expect(nextMilestone(next)?.id).toBe("turnaj-v-tatrach"); // rozhodovací milníky se přeskakují
    expect(updateMilestones(next, meta.at).reached).toHaveLength(0);
  });

  it("milník bez prahu se odemkne jen rozhodnutím", async () => {
    const world = withBalance(await seedWorld(), 10_000);
    expect(updateMilestones(world, meta.at).reached.map((m) => m.id)).not.toContain("nova-rolba");
    const { world: next, reached } = unlockMilestones(world, ["nova-rolba", "neexistuje"], "decision:r1", meta.at);
    expect(reached.map((m) => m.id)).toEqual(["nova-rolba"]);
    expect(next.milestones.find((m) => m.id === "nova-rolba")).toMatchObject({ reached: true, unlockedBy: "decision:r1" });
  });

  it("applyEvaluation zaúčtuje cenu i efekt a zapíše historii", async () => {
    const world = withBalance(await seedWorld(), 120);
    const round = makeRound([["B", 4]], {
      options: makeRound([]).options.map((o) => (o.id === "B" ? { ...o, effects: { ...o.effects, treasuryDelta: 150 } } : o)),
    });
    const ev = evaluateRound(round, world, meta.at);
    const { world: next } = applyEvaluation(world, round, ev, meta.at);
    expect(next.treasury.balance).toBe(270);
    expect(next.flags.plan_b).toBe("splněn");
    expect(next.decisionHistory.at(-1)).toMatchObject({ winningOptionId: "B", outcome: "funded", cost: 0, spent: 0 });
    expect(world.treasury.balance).toBe(120); // čistá funkce
  });

  it("completeEpisode posune čítač a zapíše kroniku", async () => {
    const next = completeEpisode(await seedWorld(), { episodeNumber: 2, title: "T", summary: "S", flags: { x: "y" } }, meta.at);
    expect(next.currentEpisode).toBe(2);
    expect(next.storyLog.at(-1)).toEqual({ episode: 2, title: "T", summary: "S" });
    expect(next.flags.x).toBe("y");
  });
});
