import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { WorldStateSchema } from "../src/domain";
import { applyTreasuryDelta, completeEpisode, nextMilestone, updateMilestones } from "../src/world-state";

const seedWorld = async () => WorldStateSchema.parse(JSON.parse(await readFile("data/seed/world.json", "utf8")));
const meta = { at: "2026-12-10T12:00:00.000Z", episode: 2, refId: "r1" };

test("applyTreasuryDelta zapíše pohyb do účetní knihy a nemění vstup", async () => {
  const world = await seedWorld();
  const next = applyTreasuryDelta(world, 30, "test", meta);
  assert.equal(next.treasury.balance, 150);
  assert.equal(world.treasury.balance, 120, "původní objekt zůstal beze změny");
  assert.deepEqual(next.treasury.ledger.at(-1), { ...meta, delta: 30, balanceAfter: 150, reason: "test" });
});

test("updateMilestones odemkne milník a nastaví příznak", async () => {
  const world = applyTreasuryDelta(await seedWorld(), 100, "test", meta); // 220
  const { world: next, reached } = updateMilestones(world, meta.at);
  assert.deepEqual(reached.map((m) => m.id), ["nove-dresy"]);
  assert.equal(next.flags.nove_dresy, true);
  assert.equal(nextMilestone(next)?.id, "nova-rolba");
  // podruhé se už nic neodemyká
  assert.equal(updateMilestones(next, meta.at).reached.length, 0);
});

test("completeEpisode posune čítač a zapíše kroniku", async () => {
  const next = completeEpisode(await seedWorld(), { episodeNumber: 2, title: "T", summary: "S", flags: { x: "y" } }, meta.at);
  assert.equal(next.currentEpisode, 2);
  assert.deepEqual(next.storyLog.at(-1), { episode: 2, title: "T", summary: "S" });
  assert.equal(next.flags.x, "y");
});
