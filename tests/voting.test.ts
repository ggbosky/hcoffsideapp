import { describe, expect, it } from "vitest";
import { determineWinner } from "../src/voting";
import { createTestApp, makeRound, SEED_ROUND } from "./helpers";

describe("determineWinner", () => {
  it("vyhrává nejvyšší váha, ne počet hlasů", () => {
    const r = determineWinner(makeRound([["A", 1], ["A", 1], ["B", 4]]));
    expect(r).toMatchObject({ winnerOptionId: "B", method: "majority", totalWeight: 6, totalVotes: 3 });
  });
  it("nedosažené kvórum → výchozí možnost", () => {
    expect(determineWinner(makeRound([["A", 2]]))).toMatchObject({ winnerOptionId: "B", method: "quorum_default" });
  });
  it("remíza s pravidlem default → výchozí možnost", () => {
    expect(determineWinner(makeRound([["A", 2], ["B", 2]]))).toMatchObject({ winnerOptionId: "B", method: "tie_break" });
  });
  it("remíza seeded-random je deterministická", () => {
    const round = makeRound([["A", 2], ["B", 2]], { rules: { quorumWeight: 0, tieBreak: "seeded-random", defaultOptionId: "B", maxBoostPerVote: 5 } });
    const first = determineWinner(round).winnerOptionId;
    for (let i = 0; i < 5; i++) expect(determineWinner(round).winnerOptionId).toBe(first);
  });
});

describe("castVote", () => {
  it("hlas + boost přinesou body do kasy a strhnou body z konta", async () => {
    const { app } = await createTestApp();
    const r = await app.castVote(SEED_ROUND, { voterId: "nova-fanynka", optionId: "B", boost: 4 });
    expect(r.vote.weight).toBe(5);
    expect(r.voter.points).toBe(10 - 4);
    expect(r.treasuryBalance).toBe(120 + 1 + 4); // vote 1 + boost 4×1
    const types = r.round.contributions.filter((c) => c.userId === "nova-fanynka").map((c) => c.type);
    expect(types).toEqual(["vote", "boost"]);
  });

  it("brání duplicitnímu hlasu podle uživatele i podle relace", async () => {
    const { app } = await createTestApp();
    await expect(app.castVote(SEED_ROUND, { voterId: "pepa-z-tribuny", optionId: "A" })).rejects.toThrow(/už v tomto kole/);
    await app.castVote(SEED_ROUND, { voterId: "x1", optionId: "A", sessionId: "session-abcdef01" });
    await expect(app.castVote(SEED_ROUND, { voterId: "x2", optionId: "A", sessionId: "session-abcdef01" })).rejects.toThrow(/zařízení/);
  });

  it("validuje vstupy", async () => {
    const { app } = await createTestApp();
    await expect(app.castVote(SEED_ROUND, { voterId: "x", optionId: "A", boost: 6 })).rejects.toThrow(/Maximální posílení/);
    await expect(app.castVote(SEED_ROUND, { voterId: "x", optionId: "C" })).rejects.toThrow(/neexistuje/);
    await expect(app.castVote(SEED_ROUND, { voterId: "<script>", optionId: "A" })).rejects.toThrow();
    await expect(app.castVote(SEED_ROUND, { voterId: "x", optionId: "A", boost: -1 })).rejects.toThrow();
    await expect(app.castVote("neexistuje", { voterId: "x", optionId: "A" })).rejects.toThrow(/nebylo nalezeno/);
  });

  it("po termínu kola už hlasovat nejde", async () => {
    const { app, clock } = await createTestApp();
    clock.now += 49 * 3_600_000;
    await expect(app.castVote(SEED_ROUND, { voterId: "pozdni", optionId: "A" })).rejects.toThrow(/vypršel/);
  });

  it("souběžné hlasy se neztratí (zámek serializuje zápisy)", async () => {
    const { app } = await createTestApp();
    await Promise.all(Array.from({ length: 20 }, (_, i) => app.castVote(SEED_ROUND, { voterId: `fan-${i}`, optionId: i % 2 ? "A" : "B" })));
    const round = await app.getRound(SEED_ROUND);
    expect(round.votes).toHaveLength(3 + 20);
    expect((await app.snapshot()).world.treasury.balance).toBe(120 + 20);
  });
});
