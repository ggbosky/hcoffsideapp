import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { WorldStateSchema } from "../src/domain";
import { loadEconomyConfig, postToTreasury } from "../src/economy";
import { createTestApp, SEED_ROUND } from "./helpers";

describe("konfigurace ekonomiky", () => {
  it("config/economy.json je validní a obsahuje všechny typy interakcí", () => {
    const cfg = loadEconomyConfig("config/economy.json");
    expect(Object.keys(cfg.interactions)).toEqual(expect.arrayContaining(["vote", "like", "comment", "share", "follow"]));
  });
});

describe("postToTreasury", () => {
  it("vede zůstatek, celkové příjmy/výdaje a účetní knihu", async () => {
    const world = WorldStateSchema.parse(JSON.parse(await readFile("data/seed/world.json", "utf8")));
    const meta = { at: "2026-12-10T12:00:00.000Z", episode: 2, refId: "r" };
    let w = postToTreasury(world, { ...meta, delta: 30, kind: "contribution", reason: "+" });
    w = postToTreasury(w, { ...meta, delta: -50, kind: "cost", reason: "-" });
    expect(w.treasury).toMatchObject({ balance: 100, totalRaised: 150, totalSpent: 50 });
    expect(w.treasury.ledger.at(-1)).toMatchObject({ kind: "cost", delta: -50, balanceAfter: 100 });
    expect(world.treasury.balance).toBe(120); // vstup se nemění
  });
});

describe("interakce (like, komentář, sdílení, sledování)", () => {
  it("přičte body dle konfigurace", async () => {
    const { app } = await createTestApp();
    const like = await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "like" });
    const share = await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "share" });
    expect(like.contribution.points).toBe(1);
    expect(share.treasuryBalance).toBe(120 + 1 + 5);
  });

  it("hlídá limity za kolo i doživotní limit sledování", async () => {
    const { app } = await createTestApp();
    await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "share" });
    await expect(app.recordInteraction(SEED_ROUND, { userId: "eva", type: "share" })).rejects.toThrow(/Limit/);
    for (let i = 0; i < 3; i++) await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "comment", note: `#${i}` });
    await expect(app.recordInteraction(SEED_ROUND, { userId: "eva", type: "comment" })).rejects.toThrow(/3×/);
    await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "follow" });
    await expect(app.recordInteraction(SEED_ROUND, { userId: "eva", type: "follow" })).rejects.toThrow(/sleduje/);
  });

  it("opakovaný požadavek se stejným requestId se nezapočte dvakrát", async () => {
    const { app } = await createTestApp();
    const a = await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "like", requestId: "req-1" });
    const b = await app.recordInteraction(SEED_ROUND, { userId: "eva", type: "like", requestId: "req-1" });
    expect(b.duplicate).toBe(true);
    expect(b.contribution.id).toBe(a.contribution.id);
    expect(b.treasuryBalance).toBe(121);
  });

  it("odmítne neznámý typ i hlas zadaný jako interakce", async () => {
    const { app } = await createTestApp();
    await expect(app.recordInteraction(SEED_ROUND, { userId: "eva", type: "superlike" })).rejects.toThrow(/Neznámý/);
    await expect(app.recordInteraction(SEED_ROUND, { userId: "eva", type: "vote" })).rejects.toThrow(/hlasování/);
  });

  it("prahový milník se odemkne podle celkem vybraných bodů", async () => {
    const { app } = await createTestApp();
    // 120 + 8 fanoušků × follow (10) = 200 → „Nové dresy“
    let reached: string[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await app.recordInteraction(SEED_ROUND, { userId: `f${i}`, type: "follow" });
      reached = reached.concat(r.reachedMilestones.map((m) => m.id));
    }
    expect(reached).toEqual(["nove-dresy"]);
    expect((await app.snapshot()).world.flags.nove_dresy).toBe(true);
  });
});
