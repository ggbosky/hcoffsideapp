import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JsonFileRepository } from "../src/storage/json-file-repository";
import { SEED_DIR } from "./helpers";

async function freshRepo() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hc-offside-repo-"));
  const repo = new JsonFileRepository(dir, SEED_DIR);
  await repo.init();
  return { dir, repo };
}

describe("JsonFileRepository – atomické ukládání", () => {
  it("nevalidní změna neuloží nic (ani validní část commitu)", async () => {
    const { repo } = await freshRepo();
    const world = await repo.getWorld();
    const voters = await repo.getVoters();
    voters[0]!.points = 999;
    await expect(
      repo.commit({ voters, world: { ...world, currentEpisode: -5 } }), // currentEpisode < 0 je nevalidní
    ).rejects.toThrow();
    expect((await repo.getVoters())[0]!.points).not.toBe(999);
  });

  it("po pádu uprostřed zápisu dokončí transakci z journalu", async () => {
    const { dir, repo } = await freshRepo();
    const world = await repo.getWorld();
    // Simulace: journal zapsán, ale proces spadl dřív, než přepsal soubory.
    const changed = { ...world, currentEpisode: 7 };
    await writeFile(
      path.join(dir, ".transaction.json"),
      JSON.stringify({ writes: [{ file: "world.json", content: JSON.stringify(changed) }] }),
    );
    await new JsonFileRepository(dir, SEED_DIR).init();
    expect((await repo.getWorld()).currentEpisode).toBe(7);
    expect(existsSync(path.join(dir, ".transaction.json"))).toBe(false);
  });

  it("nedopsaný (poškozený) journal zahodí bez zásahu do dat", async () => {
    const { dir, repo } = await freshRepo();
    await writeFile(path.join(dir, ".transaction.json"), '{"writes": [{"file": "world.js');
    await new JsonFileRepository(dir, SEED_DIR).init();
    expect((await repo.getWorld()).currentEpisode).toBe(0);
  });

  it("nenechává po sobě dočasné soubory", async () => {
    const { dir, repo } = await freshRepo();
    await repo.commit({ voters: await repo.getVoters(), world: await repo.getWorld() });
    expect((await readdir(dir)).filter((f) => f.endsWith(".tmp") || f.startsWith(".transaction"))).toEqual([]);
  });

  it("data ze starší verze zálohuje a naplní znovu ze seedu", async () => {
    const { dir } = await freshRepo();
    const file = path.join(dir, "world.json");
    const old = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...old, schemaVersion: 1 }));
    const res = await new JsonFileRepository(dir, SEED_DIR).init();
    expect(res.seeded).toBe(true);
    const siblings = await readdir(path.dirname(dir));
    expect(siblings.some((f) => f.startsWith(`${path.basename(dir)}.backup-v1-`))).toBe(true);
  });
});
