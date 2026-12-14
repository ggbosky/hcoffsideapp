import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ManualBatchProvider, normalizeBatches, parseManualArgs, WebhookOrFileProvider } from "../src/ingestion";
import { buildRouter } from "../src/server/routes";
import { tallyVotes } from "../src/voting";
import { createTestApp, SEED_ROUND } from "./helpers";

const balance = async (app: Awaited<ReturnType<typeof createTestApp>>["app"]) => (await app.ctx.repo.getWorld()).treasury.balance;

describe("import hlasů: normalizace formátů", () => {
  it("plochý export ze sítě (aliasy metrik, anketa)", () => {
    const [b] = normalizeBatches({ source: "YouTube", batchId: "x1", likes: "120", comments: 7, subscribers_gained: 3, views: 999, poll: { a: 10, B: 4 } });
    expect(b).toMatchObject({ source: "youtube", batchId: "x1", mode: "cumulative", interactions: { like: 120, comment: 7, follow: 3 }, votes: { A: 10, B: 4 } });
    expect(b!.interactions).not.toHaveProperty("views");
  });

  it("seznam událostí, kanonická dávka i obálka { batches }", () => {
    const events = normalizeBatches([{ id: "e1", type: "vote", userId: "jana", optionId: "a" }], { source: "web" });
    expect(events).toHaveLength(1);
    expect(events[0]!.events[0]).toMatchObject({ id: "e1", type: "vote", optionId: "A" });
    const many = normalizeBatches({ batches: [{ source: "tiktok", mode: "delta", interactions: { like: 5 } }, { source: "web", votes: { A: 1 } }] });
    expect(many.map((b) => b.source)).toEqual(["tiktok", "web"]);
    expect(many[0]!.mode).toBe("delta");
    expect(() => normalizeBatches("nesmysl")).toThrow();
  });

  it("ruční zadání: CLI argumenty a ManualBatchProvider", async () => {
    expect(parseManualArgs(["like=120", "comments=4", "a=30", "B=12"])).toEqual({ votes: { A: 30, B: 12 }, interactions: { like: 120, comments: 4 } });
    expect(() => parseManualArgs(["like:120"])).toThrow(/klíč=číslo/);
    const p = new ManualBatchProvider(() => "2026-12-10T12:00:00.000Z").add({ source: "instagram", interactions: { Likes: 10, followers: 2 }, votes: { a: 3 }, by: "Redakce" });
    const [b] = await p.collect();
    expect(b).toMatchObject({ source: "instagram", mode: "cumulative", interactions: { like: 10, follow: 2 }, votes: { A: 3 } });
    expect(b!.note).toContain("Redakce");
    expect(p.kind).toBe("manual");
  });

  it("WebhookOrFileProvider: soubor a HTTP endpoint", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hc-ingest-"));
    const file = path.join(dir, "export.json");
    await writeFile(file, JSON.stringify({ source: "facebook", reactions: 40, shares: 2 }));
    const [fromFile] = await WebhookOrFileProvider.fromFile(file).collect();
    expect(fromFile).toMatchObject({ source: "facebook", interactions: { like: 40, share: 2 } });
    await expect(WebhookOrFileProvider.fromFile(path.join(dir, "chybi.json")).collect()).rejects.toMatchObject({ code: "ingest_file_unreadable" });

    const fakeFetch = (async (url: string | URL | Request) => {
      expect(String(url)).toBe("https://api.example.org/stats");
      return new Response(JSON.stringify({ batchId: "w-9", votes: { B: 5 } }), { headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const [fromUrl] = await WebhookOrFileProvider.fromUrl("https://api.example.org/stats", { source: "web" }, { fetch: fakeFetch }).collect();
    expect(fromUrl).toMatchObject({ source: "web", batchId: "w-9", votes: { B: 5 } });
    const failing = (async () => new Response("x", { status: 500 })) as unknown as typeof fetch;
    await expect(WebhookOrFileProvider.fromUrl("https://api.example.org/stats", {}, { fetch: failing }).collect()).rejects.toMatchObject({ code: "ingest_fetch_failed" });
  });
});

describe("import hlasů → bodový engine (váhy z kroku 2)", () => {
  it("souhrny: body = rozdíl × body z economy.json × multiplier; opakovaný import nic nepřidá, oprava dolů ubere", async () => {
    const { app } = await createTestApp();
    const eco = app.config.economy.interactions;
    const src = app.config.production.ingestion.sources.instagram!;
    const b0 = await balance(app);

    const r1 = await app.ingestManual({ source: "instagram", interactions: { like: 100, comment: 10 }, votes: { A: 20 } });
    const expected1 = (100 * eco.like!.points + 10 * eco.comment!.points + 20 * eco.vote!.points) * src.multiplier;
    expect(r1.pointsDelta).toBe(expected1);
    expect(await balance(app)).toBe(b0 + expected1);

    // stejné součty znovu → 0
    const r2 = await app.ingestManual({ source: "instagram", interactions: { like: 100, comment: 10 }, votes: { A: 20 } });
    expect(r2.pointsDelta).toBe(0);
    // přírůstek
    const r3 = await app.ingestManual({ source: "instagram", interactions: { like: 130, comment: 10 }, votes: { A: 20 } });
    expect(r3.pointsDelta).toBe(30 * eco.like!.points * src.multiplier);
    expect(r3.interactionsDelta).toEqual({ like: 30 });
    // oprava dolů (překlep) → záporná úprava v kase
    const r4 = await app.ingestManual({ source: "instagram", interactions: { like: 110, comment: 10 }, votes: { A: 20 } });
    expect(r4.pointsDelta).toBe(-20 * eco.like!.points * src.multiplier);
    const world = await app.ctx.repo.getWorld();
    expect(world.treasury.ledger.at(-1)).toMatchObject({ kind: "adjustment", delta: r4.pointsDelta });
    // delta režim: přičte
    const r5 = await app.ingestManual({ source: "instagram", interactions: { share: 2 }, mode: "delta" });
    expect(r5.pointsDelta).toBe(2 * eco.share!.points * src.multiplier);

    // souhrn zdroje v kole + body podle typu ve vyhodnocení
    const round = await app.getRound(SEED_ROUND);
    const ext = round.external!.find((e) => e.source === "instagram")!;
    expect(ext).toMatchObject({ interactions: { like: 110, comment: 10, share: 2 }, votes: { A: 20 }, voteWeight: src.voteWeight });
    expect(ext.batches).toHaveLength(5);
    expect(ext.points).toBe(expected1 + 30 * src.multiplier - 20 * src.multiplier + 2 * eco.share!.points * src.multiplier);
    const contribs = round.contributions.filter((c) => c.userId === "ext.instagram");
    expect(contribs.reduce((s, c) => s + c.points, 0)).toBeCloseTo(ext.points, 5);
  });

  it("externí hlasy se započtou do výsledku s vahou zdroje a mohou rozhodnout kolo", async () => {
    const { app } = await createTestApp();
    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 2 });
    const before = tallyVotes(await app.getRound(SEED_ROUND));
    const at = (t: typeof before, id: string) => t.find((x) => x.optionId === id)!;
    await app.ingestManual({ source: "youtube", votes: { A: 40 } }); // voteWeight 0.5 → váha 20
    const tally = tallyVotes(await app.getRound(SEED_ROUND));
    expect(at(tally, "A")).toEqual({ optionId: "A", votes: at(before, "A").votes + 40, weight: at(before, "A").weight + 20 });
    expect(at(tally, "B")).toEqual(at(before, "B"));
    expect(at(tally, "A").weight).toBeGreaterThan(at(tally, "B").weight);
    const closed = await app.closeRoundAndGenerate();
    expect(closed!.evaluation.winnerOptionId).toBe("A");
    expect(closed!.evaluation.pointsByType.vote).toBeGreaterThan(0);
  });

  it("strop bodů zdroje za kolo, duplicitní dávka, neznámý zdroj a neexistující možnost", async () => {
    const { app } = await createTestApp();
    const cap = app.config.production.ingestion.sources.youtube!.maxPointsPerRound!;
    const r = await app.ingestBatch({ source: "youtube", batchId: "yt-1", interactions: { like: 100_000 }, votes: { C: 5 } });
    expect(r.pointsDelta).toBe(cap);
    expect(r.warnings.join(" ")).toMatch(/Strop zdroje/);
    expect(r.warnings.join(" ")).toMatch(/Možnost C/);
    const b = await balance(app);
    const dup = await app.ingestBatch({ source: "youtube", batchId: "yt-1", interactions: { like: 200_000 } });
    expect(dup.duplicate).toBe(true);
    expect(await balance(app)).toBe(b);
    await expect(app.ingestBatch({ source: "myspace", interactions: { like: 1 } })).rejects.toMatchObject({ code: "unknown_source" });
  });

  it("události z vlastního webu jdou přes běžné hlasování a interakce (limity, idempotence)", async () => {
    const { app } = await createTestApp();
    const eco = app.config.economy;
    const b0 = await balance(app);
    const payload = {
      source: "web",
      batchId: "web-1",
      events: [
        { id: "e1", type: "vote", userId: "jana_k", optionId: "A" },
        { id: "e2", type: "like", userId: "jana_k" },
        { id: "e3", type: "comment", userId: "petr", note: "Rolbu!" },
        { id: "e4", type: "vote", userId: "petr", optionId: "Z" },
        { id: "e5", type: "tanec", userId: "petr" },
      ],
    };
    const [r] = await app.ingestPayload(payload);
    const status = Object.fromEntries(r!.events.map((e) => [e.id, e.status]));
    expect(status).toEqual({ e1: "applied", e2: "applied", e3: "applied", e4: "rejected", e5: "rejected" });
    expect(r!.eventPoints).toBe(eco.interactions.vote!.points + eco.interactions.like!.points + eco.interactions.comment!.points);
    expect(await balance(app)).toBe(b0 + r!.eventPoints);
    const round = await app.getRound(SEED_ROUND);
    expect(round.votes.find((v) => v.voterId === "jana_k")).toMatchObject({ optionId: "A" });

    // stejné události v nové dávce → duplicitní, body se nepřičtou
    const [again] = await app.ingestPayload({ ...payload, batchId: "web-2" });
    expect(again!.events.filter((e) => e.status === "duplicate").map((e) => e.id)).toEqual(["e1", "e2", "e3"]);
    expect(again!.eventPoints).toBe(0);

    // ze sociální sítě: uživatel dostane prefix zdroje (oddělené konto)
    const [social] = await app.ingestPayload({ source: "tiktok", events: [{ id: "t1", type: "like", userId: "jana_k" }] });
    expect(social!.events[0]!.status).toBe("applied");
    expect((await app.getRound(SEED_ROUND)).contributions.some((c) => c.userId === "tiktok.jana_k")).toBe(true);
  });

  it("uzavřené kolo import odmítne", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    await expect(app.ingestManual({ source: "manual", roundId: SEED_ROUND, interactions: { like: 1 } })).rejects.toMatchObject({ status: 409 });
  });
});

describe("HTTP: webhook a ruční formulář", () => {
  const call = (router: ReturnType<typeof buildRouter>, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => {
    const u = new URL(url, "http://localhost");
    const m = router.match(method, u.pathname)!;
    return m.handler({ params: m.params, query: u.searchParams, body, headers });
  };

  it("webhook vyžaduje INGEST_WEBHOOK_TOKEN v hlavičce", async () => {
    const off = await createTestApp();
    await expect(call(buildRouter(off.app), "POST", "/api/ingest/webhook", { likes: 1 })).rejects.toMatchObject({ code: "webhook_disabled", status: 403 });

    const { app } = await createTestApp({ config: { ingest: { webhookToken: "tajne-123" } } });
    const router = buildRouter(app);
    await expect(call(router, "POST", "/api/ingest/webhook", { likes: 1 })).rejects.toMatchObject({ status: 401 });
    await expect(call(router, "POST", "/api/ingest/webhook", { likes: 1 }, { "x-ingest-token": "spatne" })).rejects.toMatchObject({ status: 401 });
    const ok = (await call(router, "POST", "/api/ingest/webhook?source=facebook", { batchId: "fb-1", reactions: 10 }, { "x-ingest-token": "tajne-123" })) as {
      results: { source: string; pointsDelta: number }[];
    };
    expect(ok.results[0]).toMatchObject({ source: "facebook", pointsDelta: 10 * app.config.production.ingestion.sources.facebook!.multiplier });
    // i Authorization: Bearer
    const bearer = (await call(router, "POST", "/api/ingest/webhook", { source: "facebook", batchId: "fb-2", reactions: 12 }, { authorization: "Bearer tajne-123" })) as { ok: boolean };
    expect(bearer.ok).toBe(true);
  });

  it("ruční formulář za kolo + přehled zdrojů", async () => {
    const { app } = await createTestApp();
    const router = buildRouter(app);
    const r = (await call(router, "POST", `/api/rounds/${SEED_ROUND}/ingest`, { source: "instagram", interactions: { like: "50" }, votes: { B: 8 }, by: "Redakce" })) as { pointsDelta: number };
    expect(r.pointsDelta).toBeGreaterThan(0);
    const info = (await call(router, "GET", `/api/rounds/${SEED_ROUND}/ingest`)) as { external: { source: string }[]; sources: { id: string }[] };
    expect(info.external.map((e) => e.source)).toEqual(["instagram"]);
    expect(info.sources.map((s) => s.id)).toContain("youtube");
  });
});
