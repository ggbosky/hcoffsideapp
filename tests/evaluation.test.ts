import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { WorldStateSchema } from "../src/domain";
import { closeVotingRound, evaluateRound, type PlanNext } from "../src/voting";
import { createTestApp, makeRound, SEED_ROUND, withBalance } from "./helpers";

const AT = "2026-12-10T12:00:00.000Z";
const seedWorld = async () => WorldStateSchema.parse(JSON.parse(await readFile("data/seed/world.json", "utf8")));

/** Jednoduchý plánovač navazujícího kola (bez generátoru scénáře). */
const planNext: PlanNext = async () => ({
  proposal: {
    question: "Co dál?",
    options: [
      { id: "A", label: "Dál", description: "", cost: 50 },
      { id: "B", label: "Stát", description: "", cost: 0 },
    ],
  },
});

describe("Evaluation Engine – evaluateRound (čistá funkce)", () => {
  it("dostatek bodů → funded: plná cena a pozitivní efekt", async () => {
    const round = makeRound([["A", 4], ["B", 1]]);
    const ev = evaluateRound(round, withBalance(await seedWorld(), 120), AT);
    expect(ev.winnerOptionId).toBe("A");
    expect(ev.outcome).toBe("funded");
    expect(ev.cost).toBe(100);
    expect(ev.spent).toBe(100);
    expect(ev.shortfall).toBe(0);
    expect(ev.balanceAfter).toBe(20);
    expect(ev.applied.label).toBe("Plán A");
    expect(ev.applied.effects.setFlags).toEqual({ plan_a: "splněn" });
  });

  it("nedostatek bodů → fallback: nouzové řešení a jen jeho cena", async () => {
    const round = makeRound([["A", 4], ["B", 1]]);
    const ev = evaluateRound(round, withBalance(await seedWorld(), 60), AT);
    expect(ev.outcome).toBe("fallback");
    expect(ev.shortfall).toBe(40);
    expect(ev.spent).toBe(10);
    expect(ev.balanceAfter).toBe(50);
    expect(ev.applied.label).toBe("Improvizace A");
    expect(ev.applied.effects.setFlags).toEqual({ plan_a: "improvizace" });
  });

  it("nouzové řešení nezadluží kasu – zaplatí se nejvýš zůstatek", async () => {
    const ev = evaluateRound(makeRound([["A", 5]]), withBalance(await seedWorld(), 4), AT);
    expect(ev.outcome).toBe("fallback");
    expect(ev.spent).toBe(4);
    expect(ev.balanceAfter).toBe(0);
  });

  it("sečte body nasbírané v kole podle typu", async () => {
    const at = AT;
    const c = (type: string, points: number) => ({ id: type + points, type, userId: "u", sessionId: null, points, at, requestId: null, note: null });
    const round = makeRound([["A", 3]], { contributions: [c("vote", 1), c("boost", 2), c("share", 5), c("comment", 2), c("comment", 2)] });
    const ev = evaluateRound(round, await seedWorld(), AT);
    expect(ev.roundPoints).toBe(12);
    expect(ev.pointsByType).toEqual({ vote: 1, boost: 2, share: 5, comment: 4 });
  });
});

describe("closeVotingRound() – celý průběh nad úložištěm", () => {
  it("splnění cíle: odečte cenu, odemkne milník, zapíše historii a založí další kolo", async () => {
    const { app } = await createTestApp();
    // Seed: kasa 120, volba A stojí 150 → komunita musí přispět ≥ 30.
    await app.recordInteraction(SEED_ROUND, { userId: "jana", type: "follow" }); // +10
    await app.recordInteraction(SEED_ROUND, { userId: "jana", type: "share" }); // +5
    await app.castVote(SEED_ROUND, { voterId: "jana", optionId: "A", boost: 5 }); // +1 +5
    await app.castVote(SEED_ROUND, { voterId: "petr", optionId: "A", boost: 5 }); // +1 +5
    await app.recordInteraction(SEED_ROUND, { userId: "petr", type: "share" }); // +5 → 152

    const r = await closeVotingRound(app.ctx, SEED_ROUND, { planNext });

    expect(r.evaluation.outcome).toBe("funded");
    expect(r.evaluation.balanceBefore).toBe(152);
    expect(r.evaluation.spent).toBe(150);
    expect(r.world.treasury.balance).toBe(2);
    expect(r.world.treasury.totalSpent).toBe(150);
    expect(r.world.flags.ivan_v_klubu).toBe(true);
    expect(r.world.flags.ivan_plny_uvazek).toBe(true); // unlockFlag milníku
    expect(r.reachedMilestones.map((m) => m.id)).toContain("brankar-na-plny-uvazek");
    expect(r.world.decisionHistory.at(-1)).toMatchObject({ winningOptionId: "A", outcome: "funded", spent: 150, cost: 150 });

    // d) navazující kolo je založené a aktivní
    expect(r.nextRound.status).toBe("open");
    expect(r.nextRound.forEpisode).toBe(2);
    expect(r.world.activeRoundId).toBe(r.nextRound.id);
    const stored = await app.ctx.repo.getRound(SEED_ROUND);
    expect(stored?.status).toBe("closed");
    expect(stored?.nextRoundId).toBe(r.nextRound.id);
    expect(stored?.result?.outcome).toBe("funded");
  });

  it("nedostatek bodů: aktivuje nouzové řešení a zapíše ho do historie", async () => {
    const { app } = await createTestApp();
    // Seed hlasy: A = 4 b., B = 2 b.; kasa 120 < 150 → nouzové řešení (cena 20).
    const r = await closeVotingRound(app.ctx, SEED_ROUND, { planNext });

    expect(r.evaluation.winnerOptionId).toBe("A");
    expect(r.evaluation.outcome).toBe("fallback");
    expect(r.evaluation.shortfall).toBe(30);
    expect(r.evaluation.applied.label).toBe("Ivan zůstane za slib a guláš");
    expect(r.world.treasury.balance).toBe(100);
    expect(r.world.flags.ivan_motivace).toBe("kolísavá");
    expect(r.world.flags.ivan_plny_uvazek).toBeUndefined();
    expect(r.world.milestones.find((m) => m.id === "brankar-na-plny-uvazek")?.reached).toBe(false);
    expect(r.world.decisionHistory.at(-1)).toMatchObject({ outcome: "fallback", appliedLabel: "Ivan zůstane za slib a guláš", spent: 20 });
    expect(r.nextRound.status).toBe("open");
  });

  it("odměňuje fanoušky: účast + bonus za vítěznou stranu", async () => {
    const { app } = await createTestApp();
    await closeVotingRound(app.ctx, SEED_ROUND, { planNext });
    expect((await app.getVoter("pepa-z-tribuny")).points).toBe(8 + 1 + 2); // hlasoval A (vítěz)
    expect((await app.getVoter("realista-77")).points).toBe(9 + 1); // hlasoval B
  });

  it("selže-li plánování dalšího kola (např. generátor), neuloží se nic", async () => {
    const { app } = await createTestApp();
    const before = await app.snapshot();
    await expect(
      closeVotingRound(app.ctx, SEED_ROUND, {
        planNext: async () => {
          throw new Error("generátor spadl");
        },
      }),
    ).rejects.toThrow("generátor spadl");
    const after = await app.snapshot();
    expect(after.world).toEqual(before.world);
    expect(after.activeRound?.status).toBe("open");
  });

  it("uzavřené kolo nejde uzavřít znovu", async () => {
    const { app } = await createTestApp();
    await closeVotingRound(app.ctx, SEED_ROUND, { planNext });
    await expect(closeVotingRound(app.ctx, SEED_ROUND, { planNext })).rejects.toThrow(/uzavřené/);
  });
});
