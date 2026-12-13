import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createTestApp } from "./helpers";

test("celá smyčka: hlasování → díl → nové hlasování → další díl → postprodukce", async () => {
  const { app, dir } = await createTestApp();

  await app.castVote("round-ep002-seed", { voterId: "fanousek", optionId: "B", boost: 5 }); // B = 2 + 6 = 8 > A = 4
  const first = await app.generateNextEpisode();
  assert.equal(first.episode.id, "ep-002");
  assert.equal(first.episode.basedOn.winningOptionId, "B");
  assert.equal(first.sourceRound.status, "consumed");
  assert.equal(first.sourceRound.episodeId, "ep-002");
  assert.equal(first.nextRound.status, "open");
  assert.equal(first.nextRound.forEpisode, 3);
  assert.equal(first.episode.nextRoundId, first.nextRound.id);

  let s = await app.snapshot();
  assert.equal(s.world.currentEpisode, 2);
  assert.equal(s.world.flags.ivan_v_klubu, false);
  assert.equal(s.world.activeRoundId, first.nextRound.id);
  assert.equal(s.world.storyLog.at(-1)?.episode, 2);
  assert.ok(s.world.milestones.find((m) => m.id === "nove-dresy")?.reached, "kasa 120 + 5 + 150 překročila 200");

  // Druhý díl z nového kola (bez hlasů → kvórum nedosaženo → nouzová volba)
  const second = await app.generateNextEpisode();
  assert.equal(second.episode.id, "ep-003");
  assert.equal(second.episode.basedOn.resolutionMethod, "fallback_quorum");
  s = await app.snapshot();
  assert.equal(s.world.currentEpisode, 3);
  assert.equal(s.episodes.length, 2);

  // Opakované vygenerování ze spotřebovaného kola selže
  await assert.rejects(app.generateNextEpisode({ roundId: "round-ep002-seed" }), /už díl vznikl/);

  const produced = await app.produceEpisode("ep-002");
  assert.equal(produced.production.status, "prepared");
  assert.deepEqual(produced.production.steps.map((st) => st.stage), ["audio", "visual", "render", "publish"]);
  for (const f of ["audio-cues.json", "visual-prompts.json", "timeline.json", "publish.json"]) {
    assert.ok(existsSync(path.join(dir, "output", "ep-002", f)), f);
  }
});

test("souběžné hlasy se neztratí (zámek serializuje zápisy)", async () => {
  const { app } = await createTestApp();
  await Promise.all(
    Array.from({ length: 20 }, (_, i) => app.castVote("round-ep002-seed", { voterId: `fan-${i}`, optionId: i % 2 ? "A" : "B" })),
  );
  const round = await app.getRound("round-ep002-seed");
  assert.equal(round.votes.length, 3 + 20);
});
