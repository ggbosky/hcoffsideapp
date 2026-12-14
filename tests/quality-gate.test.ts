import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config";
import type { OperationsConfig } from "../src/operations-config";
import { parseSrtStats } from "../src/quality-gate";
import { findFfmpeg } from "../src/renderer";
import { createTestApp } from "./helpers";

const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");
const e2e = ffmpeg ? it : it.skip;

const base = loadConfig({ IMAGE_PROVIDER: "local" });
const ops = (patch: (o: OperationsConfig) => void): OperationsConfig => {
  const o = structuredClone(base.operations);
  patch(o);
  return o;
};

describe("quality gate", () => {
  it("SRT: počet titulků a konec posledního", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,500\nAhoj\n\n2\n00:01:00,000 --> 00:01:03,250\nČau\n";
    expect(parseSrtStats(srt)).toEqual({ cues: 2, lastEndSec: 63.25 });
    expect(parseSrtStats("")).toEqual({ cues: 0, lastEndSec: 0 });
  });

  e2e("render → kontrola projde; poškozené titulky / plán → video přestane být „hotové“", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    const ep = await app.renderEpisodeVideo("ep-001");
    const gate = ep.qualityGate?.video;
    expect(gate).toMatchObject({ stage: "video", status: "pass", enforce: "block", subject: ep.video!.full!.renderedAt });
    expect(gate!.checks.map((c) => c.id)).toEqual(
      expect.arrayContaining(["audio.manifest", "audio.mix", "audio.lines", "video.file", "video.tracks", "video.drift", "video.length", "video.minLength", "subtitles.file", "subtitles.timeline", "metadata.plan", "timeline.scenes", "timeline.order"]),
    );
    expect(existsSync(path.join(dir, "output", "episodes", "ep-001", "quality-gate.md"))).toBe(true);
    expect((await app.pipelineView("ep-001")).stage).toBe("video_ready");

    // Prázdné titulky → kontrola selže a díl už není „video hotové“ (další běh video přerenderuje)
    const out = path.join(dir, "output");
    await writeFile(path.join(out, ep.video!.subtitlesPath!), "");
    let r = await app.runQualityGate("ep-001");
    expect(r.video?.status).toBe("fail");
    expect(r.video?.checks.find((c) => c.id === "subtitles.file")?.detail).toContain("prázdný");
    let view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("audio_ready");
    expect(view.nextStep).toBe("video");

    // Vizuální plán bez jedné scény → nesedí počet scén s časovou osou
    const planFile = path.join(out, ep.video!.planPath);
    const plan = JSON.parse(await readFile(planFile, "utf8"));
    plan.segments = plan.segments.filter((s: { sceneNumber: number | null }) => s.sceneNumber !== 2);
    await writeFile(planFile, JSON.stringify(plan));
    r = await app.runQualityGate("ep-001");
    const scenes = r.video!.checks.find((c) => c.id === "timeline.scenes")!;
    expect(scenes.status).toBe("fail");
    expect(scenes.detail).toMatch(/scénář \d+, vizuální plán \d+, zvuková osa \d+/);
    expect(r.video!.checks.find((c) => c.id === "timeline.order")?.detail).toContain("scéna 2 ve vizuálním plánu chybí");

    // Po přerenderování je vše zase v pořádku
    await app.renderEpisodeVideo("ep-001");
    view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("video_ready");
  });

  e2e("délka mimo cíl při renderu: block → krok video selže; warn → jen zapíše", async () => {
    const blocking = await createTestApp({ config: { operations: ops((o) => (o.qualityGate.duration = { targetSec: 60, warnTolerance: 0.1, failTolerance: 0.5 })) } });
    await blocking.app.closeRoundAndGenerate();
    await expect(blocking.app.renderEpisodeVideo("ep-001")).rejects.toMatchObject({ code: "quality_gate_failed" });
    const view = await blocking.app.pipelineView("ep-001");
    expect(view.stage).toBe("failed");
    expect(view.failure).toMatchObject({ step: "video", code: "quality_gate_failed" });
    expect(view.failure?.reason).toContain("Celková délka dílu");
    const ep = await blocking.app.getEpisode("ep-001");
    expect(ep.video?.full).not.toBeNull(); // video zůstane k prohlédnutí
    expect(ep.production.steps.find((s) => s.stage === "qa_video")?.status).toBe("failed");

    const warn = await createTestApp({
      config: { operations: ops((o) => Object.assign(o.qualityGate, { enforce: "warn", duration: { targetSec: 60, warnTolerance: 0.1, failTolerance: 0.5 } })) },
    });
    await warn.app.closeRoundAndGenerate();
    const ok = await warn.app.renderEpisodeVideo("ep-001");
    expect(ok.qualityGate?.video?.status).toBe("fail");
    expect((await warn.app.pipelineView("ep-001")).stage).toBe("video_ready");
  });

  e2e("balíček: chybějící/poškozený soubor → nečeká na schválení, krok balíček selže", async () => {
    const { app } = await createTestApp({ config: { operations: ops((o) => (o.qualityGate.minBytes.image = 50_000_000)) } });
    await app.closeRoundAndGenerate();
    await app.renderEpisodeVideo("ep-001");
    await expect(app.preparePublication("ep-001")).rejects.toMatchObject({ code: "quality_gate_failed" });
    const view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("failed");
    expect(view.failure).toMatchObject({ step: "package" });
    const ep = await app.getEpisode("ep-001");
    expect(ep.qualityGate?.package?.checks.find((c) => c.id === "package.thumbnail")?.status).toBe("fail");
    expect(ep.qualityGate?.video?.status).toBe("pass");
  });
});
