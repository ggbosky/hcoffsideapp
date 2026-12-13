import assert from "node:assert/strict";
import { test } from "node:test";
import type { VotingRound } from "../src/domain";
import { resolveRound } from "../src/voting";
import { createTestApp } from "./helpers";

const AT = "2026-12-10T12:00:00.000Z";
function round(votes: [string, number][], rules: Partial<VotingRound["rules"]> = {}): VotingRound {
  return {
    id: "round-test",
    forEpisode: 2,
    question: "?",
    context: "",
    options: ["A", "B"].map((id) => ({ id, label: id, description: "", effects: { treasuryDelta: 0, setFlags: {} } })),
    votes: votes.map(([optionId, weight], i) => ({ voterId: `v${i}`, optionId, weight, boost: weight - 1, castAt: AT })),
    rules: { quorumWeight: 3, tieBreak: "fallback", fallbackOptionId: "B", maxBoostPerVote: 5, ...rules },
    status: "open",
    result: null,
    openedAt: AT,
    closesAt: null,
    episodeId: null,
  };
}

test("vyhrává možnost s nejvyšší vahou, ne s nejvíce hlasy", () => {
  const r = resolveRound(round([["A", 1], ["A", 1], ["B", 4]]), AT);
  assert.equal(r.winnerOptionId, "B");
  assert.equal(r.method, "majority");
  assert.equal(r.totalWeight, 6);
  assert.equal(r.totalVotes, 3);
});

test("nedosažené kvórum → nouzové řešení", () => {
  const r = resolveRound(round([["A", 2]]), AT);
  assert.equal(r.winnerOptionId, "B");
  assert.equal(r.method, "fallback_quorum");
});

test("remíza s pravidlem fallback → nouzová možnost", () => {
  const r = resolveRound(round([["A", 2], ["B", 2]]), AT);
  assert.equal(r.method, "tie_break");
  assert.equal(r.winnerOptionId, "B");
});

test("remíza seeded-random je deterministická", () => {
  const rd = round([["A", 2], ["B", 2]], { tieBreak: "seeded-random" });
  const first = resolveRound(rd, AT).winnerOptionId;
  for (let i = 0; i < 5; i++) assert.equal(resolveRound(rd, AT).winnerOptionId, first);
});

test("castVote: boost strhne body hlasujícímu a přiteče do kasy", async () => {
  const { app } = await createTestApp();
  const before = (await app.snapshot()).world.treasury.balance;
  const res = await app.castVote("round-ep002-seed", { voterId: "nova-fanynka", optionId: "B", boost: 4 });
  assert.equal(res.vote.weight, 5);
  assert.equal(res.voter.points, 10 - 4);
  assert.equal((await app.snapshot()).world.treasury.balance, before + 4);
});

test("castVote: duplicitní hlas, příliš velký boost a nedostatek bodů jsou odmítnuty", async () => {
  const { app } = await createTestApp();
  await assert.rejects(app.castVote("round-ep002-seed", { voterId: "pepa-z-tribuny", optionId: "A" }), /už v tomto kole/);
  await assert.rejects(app.castVote("round-ep002-seed", { voterId: "x", optionId: "A", boost: 6 }), /Maximální posílení/);
  await assert.rejects(app.castVote("round-ep002-seed", { voterId: "x", optionId: "C" }), /neexistuje/);
  await app.castVote("round-ep002-seed", { voterId: "chudak", optionId: "A", boost: 5 });
  await app.closeRound("round-ep002-seed");
  // body se nemění mimo kolo; v uzavřeném kole se hlasovat nedá
  await assert.rejects(app.castVote("round-ep002-seed", { voterId: "y", optionId: "A" }), /uzavřené/);
});

test("closeRound: odměny hlasujícím, efekty vítěze a historie rozhodnutí", async () => {
  const { app } = await createTestApp();
  const { round: closed } = await app.closeRound("round-ep002-seed");
  // seed: A = 3 + 1 = 4 b., B = 2 b. → vyhrává A
  assert.equal(closed.result?.winnerOptionId, "A");
  assert.equal(closed.status, "closed");

  const s = await app.snapshot();
  assert.equal(s.world.treasury.balance, 120 + 15);
  assert.equal(s.world.flags.kral_urazen, true);
  assert.equal(s.world.activeRoundId, null);
  assert.equal(s.world.decisionHistory.at(-1)?.winningOptionId, "A");

  const pepa = await app.getVoter("pepa-z-tribuny"); // hlasoval A: 8 + 1 účast + 2 bonus
  const realista = await app.getVoter("realista-77"); // hlasoval B: 9 + 1 účast
  assert.equal(pepa.points, 11);
  assert.equal(realista.points, 10);
});
