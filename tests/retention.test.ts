import { describe, expect, it } from "vitest";
import { narrationTexts } from "../src/audio";
import { fgHeight, hookLines } from "../src/clips";
import { zoompan } from "../src/renderer/ffmpeg-renderer";
import { punchesFor } from "../src/visual";
import { loadConfig } from "../src/config";
import type { Scene } from "../src/domain";
import { createTestApp } from "./helpers";

describe("pilotní díl a háček (retence)", () => {
  it("1. díl: háček na začátku, cold open, představení všech mluvících postav a vysvětlení hlasování", async () => {
    const { app } = await createTestApp();
    const { episode } = await app.closeRoundAndGenerate();
    const ep = episode!;
    expect(ep.episodeNumber).toBe(1);
    expect(ep.hook).toBeTruthy();
    expect(ep.hook!.split(/\s+/).length).toBeLessThanOrEqual(16);

    // cold open: první scéna, krátké repliky, žádný pomalý úvodní celek
    const cold = ep.scenes[0]!;
    expect(cold.summary).toMatch(/Cold open/);
    expect(cold.shots.some((s) => s.shotType === "establishing")).toBe(false);
    expect(cold.shots.reduce((sum, s) => sum + s.durationSec, 0)).toBeLessThanOrEqual(30);

    // pilot: každá mluvící postava se představí jménem
    const characters = await app.getCharacters();
    const pilotLines = ep.scenes
      .filter((s) => s.summary.startsWith("Pilot"))
      .flatMap((s) => s.shots.flatMap((sh) => sh.dialogue));
    for (const c of characters.filter((c) => c.canSpeak && c.status === "active")) {
      expect(pilotLines.some((l) => l.characterId === c.id && l.text.includes(c.name))).toBe(true);
    }
    expect(pilotLines.some((l) => /rozhodujete vy/i.test(l.text))).toBe(true);

    // vypravěč začíná háčkem, ne názvem seriálu
    const world = await app.ctx.repo.getWorld();
    const { intro, outro } = narrationTexts(ep, world, app.config.audio);
    expect(intro!.startsWith(ep.hook!.replace(/[.!?…]$/, ""))).toBe(true);
    expect(intro).toMatch(/pilotní díl/);
    expect(outro).toMatch(/odebírejte/i);
  });

  it("další díly: háček a cold open, ale bez pilotního představování", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const { episode } = await app.closeRoundAndGenerate();
    const ep = episode!;
    expect(ep.episodeNumber).toBe(2);
    expect(ep.scenes[0]!.summary).toMatch(/Cold open/);
    expect(ep.scenes.some((s) => s.summary.startsWith("Pilot"))).toBe(false);
    const world = await app.ctx.repo.getWorld();
    expect(narrationTexts(ep, world, app.config.audio).intro).toMatch(/díl 2/);
  });
});

describe("střih: punch-in na emotivní repliky", () => {
  const config = loadConfig({}).visual;
  const line = (start: number, text: string, emotion: string) => ({ characterId: "a", text, emotion, delivery: "", startTimeSeconds: start, durationSeconds: 2 });
  const scene = {
    sceneNumber: 1,
    locationId: "satna",
    timeOfDay: "day",
    summary: "",
    shots: [
      { shotNumber: 1, shotType: "medium", durationSec: 30, characters: ["a"], action: "", emotions: [], soundNotes: "", visualNotes: "", dialogue: [line(10, "Ahoj.", "klid"), line(13, "To snad ne!", "šok"), line(16, "Fakt?!", "překvapení"), line(25, "Gól!", "nadšení")] },
      { shotNumber: 2, shotType: "close-up", durationSec: 5, characters: ["a"], action: "", emotions: [], soundNotes: "", visualNotes: "", dialogue: [line(40, "Hurá!", "nadšení")] },
    ],
  } as unknown as Scene;

  it("přiblíží silné repliky, ale ne častěji než po punchInGapSec a ne v detailu", () => {
    const punches = punchesFor(scene, 10, 50, config);
    expect(punches.map((p) => p.start)).toEqual([3, 15]); // 13 s a 25 s (16 s je moc brzy po předchozím)
    expect(punches.every((p) => p.zoom === config.camera.punchInZoom)).toBe(true);
    expect(punchesFor(scene, 10, 50, { ...config, camera: { ...config.camera, punchInZoom: 1 } })).toEqual([]);
  });

  it("FFmpeg zoompan dostane přiblížení jen v čase repliky", () => {
    const f = zoompan({ type: "static", fromZoom: 1, toZoom: 1, fromX: 0.5, toX: 0.5, y: 0.5, punches: [{ start: 3, end: 5, zoom: 1.14 }] }, 0, 300, 1920, 1080, 30);
    expect(f).toContain("between(((on+0)/30),3.000,5.000)");
    expect(f).toContain("0.1400*");
  });
});

describe("promo klipy na sítě", () => {
  it("svislá verze přiblíží obraz na střed a hook se vejde na 2 řádky", () => {
    expect(fgHeight(1080, 1920)).toBe(800);
    expect(hookLines("Malý hokejový klub, prázdná kasa a bohatý rival", 26)).toHaveLength(2);
  });
});
