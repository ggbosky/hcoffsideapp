import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { EpisodeScript, Scene } from "../src/domain";
import { findFfmpeg, probeMp4, toSrt } from "../src/renderer";
import {
  buildEpisodeVisualPlan,
  buildSceneVisualPlan,
  ExternalImageProvider,
  imageSize,
  LocalAssetProvider,
  OpenAIImageClient,
  svgToPng,
  type ImageClient,
} from "../src/visual";
import { createTestApp } from "./helpers";

/*
 * Render se testuje, jen když je k dispozici FFmpeg (ffmpeg-static, FFMPEG_PATH nebo PATH).
 * V CI je REQUIRE_FFMPEG=1 → chybějící FFmpeg je chyba, ne přeskočení.
 */
const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");

async function episodeWithAudio() {
  const ctx = await createTestApp();
  await ctx.app.closeRoundAndGenerate();
  const ep = await ctx.app.generateEpisodeAudio("ep-001");
  const s = await ctx.app.snapshot();
  return { ...ctx, ep, world: s.world, characters: s.characters };
}

const mid = (a: { startTimeSeconds?: number; durationSeconds?: number }) => a.startTimeSeconds! + a.durationSeconds! / 2;

describe("visual: vizuální plán dílu", () => {
  it("segmenty pokrývají celou osu audia a scény sedí přesně na startTimeSeconds/durationSeconds", async () => {
    const { app, ep, world, characters } = await episodeWithAudio();
    const plan = buildEpisodeVisualPlan({ episode: ep, world, characters, config: app.config.visual });

    expect(plan.segments[0]!.startTimeSeconds).toBe(0);
    expect(plan.segments.at(-1)!.endTimeSeconds).toBeCloseTo(ep.audio!.totalDurationSeconds, 6);
    for (const [i, seg] of plan.segments.entries()) {
      if (i > 0) expect(seg.startTimeSeconds).toBe(plan.segments[i - 1]!.endTimeSeconds); // bez mezer a překryvů
      expect(seg.durationSeconds).toBeCloseTo(seg.endTimeSeconds - seg.startTimeSeconds, 6);
      // stavy obrazu pokrývají celý segment
      expect(seg.states[0]!.start).toBeCloseTo(seg.startTimeSeconds, 3);
      expect(seg.states.at(-1)!.end).toBeCloseTo(seg.endTimeSeconds, 3);
    }
    expect(plan.segments[0]!.kind).toBe("intro");
    expect(plan.segments.at(-1)!.kind).toBe("outro");

    const sceneSegs = plan.segments.filter((s) => s.kind === "scene");
    expect(sceneSegs).toHaveLength(ep.scenes.length);
    for (const scene of ep.scenes) {
      const seg = sceneSegs.find((s) => s.sceneNumber === scene.sceneNumber)!;
      expect(seg.startTimeSeconds).toBe(scene.startTimeSeconds);
      expect(seg.durationSeconds).toBeGreaterThanOrEqual(scene.durationSeconds! - 0.002);
      expect(seg.background.locationId).toBe(scene.locationId);
    }
  });

  it("v polovině každé repliky je mluvčí na scéně zvýrazněný a titulek ukazuje jeho text", async () => {
    const { app, ep, world, characters } = await episodeWithAudio();
    const plan = buildEpisodeVisualPlan({ episode: ep, world, characters, config: app.config.visual });
    const states = plan.segments.flatMap((s) => s.states);
    const cues = plan.segments.flatMap((s) => s.subtitles);

    for (const line of ep.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.dialogue))) {
      const t = mid(line);
      const st = states.find((s) => s.start <= t && t < s.end)!;
      expect(st.speakerId).toBe(line.characterId);
      const speaker = st.characters.find((c) => c.characterId === line.characterId)!;
      expect(speaker).toMatchObject({ speaking: true, expression: "talking" });
      expect(st.characters.filter((c) => c.speaking)).toHaveLength(1);
      // ostatní jsou ztlumení
      for (const c of st.characters.filter((c) => !c.speaking)) expect(c.opacity).toBeLessThan(1);

      const cue = cues.filter((c) => c.start <= t && t < c.end);
      expect(cue).toHaveLength(1);
      expect(line.text.replace(/\s+/g, " ")).toContain(cue[0]!.text.replace(/…$/, "").slice(0, 10));
      expect(cue[0]!.lines.length).toBeLessThanOrEqual(app.config.visual.subtitles.maxLines);
      for (const l of cue[0]!.lines) expect(l.length).toBeLessThanOrEqual(app.config.visual.subtitles.maxCharsPerLine + 1);
    }
    // titulky se nepřekrývají
    const sorted = [...cues].sort((a, b) => a.start - b.start);
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.start).toBeGreaterThanOrEqual(sorted[i - 1]!.end - 1e-6);
  });

  it("tabule: titulní karta, rozhodnutí z hlasování, stav kasy a hlasovací volby na konci", async () => {
    const { app, ep, world, characters } = await episodeWithAudio();
    const plan = buildEpisodeVisualPlan({ episode: ep, world, characters, config: app.config.visual });
    const boards = plan.segments.flatMap((s) => s.boards.map((b) => ({ ...b, seg: s })));
    const kinds = boards.map((b) => b.kind);
    expect(kinds).toContain("title");
    expect(kinds).toContain("decision");
    expect(kinds).toContain("treasury");
    const vote = boards.find((b) => b.kind === "vote")!;
    expect(vote.seg.kind).toBe("outro");
    expect(vote.rows).toHaveLength(ep.nextVote.options.length + 1);
    expect(vote.rows.at(-1)!.label).toMatch(/komentář.*odebírejte/); // end screen s výzvou k akci
    ep.nextVote.options.forEach((o, i) => expect(vote.rows[i]!.label).toContain(o.label));
    for (const b of boards) {
      expect(b.start).toBeGreaterThanOrEqual(b.seg.startTimeSeconds - 1e-6);
      expect(b.end).toBeLessThanOrEqual(b.seg.endTimeSeconds + 1e-6);
    }
    const treasury = boards.find((b) => b.kind === "treasury")!;
    expect(treasury.rows.map((r) => r.value).join(" ")).toContain(String(world.treasury.balance));
  });

  it("buildSceneVisualPlan: rozestavení vlevo/uprostřed/vpravo, detail jen na mluvčího, pohyb kamery", async () => {
    const { app, ep, world, characters } = await episodeWithAudio();
    const cast = characters.slice(0, 3).map((c) => c.id);
    const line = (characterId: string, start: number, duration: number) => ({
      characterId,
      text: "Tahle replika je tak akorát dlouhá na dva řádky titulků.",
      emotion: "překvapeně",
      delivery: "",
      startTimeSeconds: start,
      durationSeconds: duration,
    });
    const scene: Scene = {
      sceneNumber: 7,
      locationId: world.locations[0]!.id,
      timeOfDay: "night",
      summary: "Pomalý nájezd na lavičku.",
      startTimeSeconds: 100,
      durationSeconds: 10,
      shots: [
        {
          shotNumber: 1,
          shotType: "wide",
          durationSec: 5,
          characters: cast,
          action: "",
          emotions: [{ characterId: cast[1]!, emotion: "překvapená" }],
          dialogue: [line(cast[1]!, 100.5, 2), line(cast[0]!, 102.6, 2)],
          soundNotes: "",
          visualNotes: "nájezd",
          startTimeSeconds: 100,
          endTimeSeconds: 105,
        },
        {
          shotNumber: 2,
          shotType: "close-up",
          durationSec: 5,
          characters: cast,
          action: "",
          emotions: [],
          dialogue: [line(cast[2]!, 105.2, 4)],
          soundNotes: "",
          visualNotes: "",
          startTimeSeconds: 105,
          endTimeSeconds: 110,
        },
      ],
    };
    const warnings: string[] = [];
    const seg = buildSceneVisualPlan(scene, { episode: ep, world, characters, config: app.config.visual, start: 100, end: 110, boards: [], warnings });

    expect(seg).toMatchObject({ kind: "scene", sceneNumber: 7, startTimeSeconds: 100, endTimeSeconds: 110, durationSeconds: 10 });
    expect(seg.camera).toMatchObject({ type: "push-in", fromZoom: 1, toZoom: app.config.visual.camera.maxZoom });
    // noc bez varianty pozadí → tónování
    expect(seg.background.tint).not.toBeNull();
    expect(seg.caption?.text).toContain(world.locations[0]!.name);

    const wide = seg.states.find((s) => s.speakerId === cast[1])!;
    expect(wide.framing).toBe("wide");
    expect(wide.characters.map((c) => c.position)).toEqual(["left", "center", "right"]);
    // první postava mluví, druhá poslouchá s emocí ze scénáře („překvapená“ → výraz surprised)
    const second = seg.states.find((s) => s.speakerId === cast[0])!;
    expect(second.characters.find((c) => c.characterId === cast[0])!.expression).toBe("talking");
    expect(second.characters.find((c) => c.characterId === cast[1])!.expression).toBe("surprised");

    const close = seg.states.find((s) => s.speakerId === cast[2])!;
    expect(close.framing).toBe("close-up");
    expect(close.characters.map((c) => c.characterId)).toEqual([cast[2]]);
    expect(close.characters[0]!.anchor).toBe("bust");

    expect(seg.subtitles).toHaveLength(3);
    const speaker = characters.find((c) => c.id === cast[1])!;
    expect(seg.subtitles[0]).toMatchObject({ start: 100.5, speaker: speaker.nickname ?? speaker.name });
    expect(seg.subtitles[0]!.lines).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it("díl bez audia nejde naplánovat (časová osa je z kroku 3)", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    await expect(app.planEpisodeVisuals("ep-001")).rejects.toThrow(/audio/);
  });
});

describe("visual: knihovna obrázků", () => {
  async function libraryDirs() {
    const dir = await mkdtemp(path.join(os.tmpdir(), "hc-assets-"));
    return { dir, assetsDir: path.join(dir, "assets"), placeholderDir: path.join(dir, "cache") };
  }

  it("LocalAssetProvider: chybějící obrázky nakreslí vestavěnou kresbou, knihovnu použije přednostně", async () => {
    const { app } = await createTestApp();
    const { world, characters } = await app.snapshot();
    const { assetsDir, placeholderDir } = await libraryDirs();
    const local = new LocalAssetProvider({ assetsDir, placeholderDir });
    const location = world.locations[0]!;
    const character = characters[0]!;

    const bg = await local.background({ locationId: location.id, location, timeOfDay: "day" });
    expect(bg).toMatchObject({ source: "builtin", kind: "background" });
    expect(imageSize(await readFile(bg.file))).toMatchObject({ width: bg.width, height: bg.height });
    expect(bg.width / bg.height).toBeCloseTo(16 / 9, 1);
    const ch = await local.character({ characterId: character.id, character, expression: "surprised" });
    expect(ch.source).toBe("builtin");
    expect(ch.height).toBeGreaterThan(ch.width);
    // vestavěná kresba není závada – žádné upozornění
    expect(local.warnings.length).toBe(0);

    // Do knihovny přidáme neutral → pro „surprised“ se použije (náhradní výraz), ne zástupný obrázek.
    const png = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="40" height="80"><rect width="40" height="80" fill="red"/></svg>`);
    await mkdir(path.join(assetsDir, "characters", character.id), { recursive: true });
    await writeFile(path.join(assetsDir, "characters", character.id, "neutral.png"), png);
    await mkdir(path.join(assetsDir, "backgrounds"), { recursive: true });
    await writeFile(path.join(assetsDir, "backgrounds", `${location.id}--night.png`), png);

    const fresh = new LocalAssetProvider({ assetsDir, placeholderDir });
    const lib = await fresh.character({ characterId: character.id, character, expression: "surprised" });
    expect(lib).toMatchObject({ source: "library", width: 40, height: 80 });
    expect(lib.note).toMatch(/neutral/);
    expect((await fresh.background({ locationId: location.id, location, timeOfDay: "night" })).source).toBe("library");
    expect((await fresh.background({ locationId: location.id, location, timeOfDay: "day" })).source).toBe("builtin");
    expect(() => fresh.resolvePath("../mimo.png")).toThrow(/mimo/);
  });

  it("ExternalImageProvider: chybějící obrázky vygeneruje, uloží do knihovny, výrazy dělá úpravou neutrálního", async () => {
    const { app } = await createTestApp();
    const { world, characters } = await app.snapshot();
    const { assetsDir, placeholderDir } = await libraryDirs();
    const png = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="30" height="60"><rect width="30" height="60" fill="blue"/></svg>`);
    const calls: { op: string; prompt: string; size: string; transparent: boolean; image?: Buffer }[] = [];
    const client: ImageClient = {
      name: "fake",
      generate: async (r) => (calls.push({ op: "generate", ...r }), png),
      edit: async (r) => (calls.push({ op: "edit", ...r }), png),
    };
    const ext = new ExternalImageProvider(new LocalAssetProvider({ assetsDir, placeholderDir }), client, {
      style: "STYL",
      generateExpressions: ["neutral", "talking"],
      maxImagesPerRun: 3,
    });
    const location = world.locations[0]!;
    const character = characters[0]!;

    const bg = await ext.background({ locationId: location.id, location, timeOfDay: "day" });
    expect(bg.source).toBe("generated");
    expect(existsSync(path.join(assetsDir, "backgrounds", `${location.id}.png`))).toBe(true);
    expect(calls[0]).toMatchObject({ op: "generate", size: "landscape", transparent: false });
    expect(calls[0]!.prompt).toContain("STYL");
    expect(calls[0]!.prompt).toContain(location.name);

    const talking = await ext.character({ characterId: character.id, character, expression: "talking" });
    expect(talking.source).toBe("generated");
    expect(calls.map((c) => c.op)).toEqual(["generate", "generate", "edit"]); // neutral → úprava na talking
    expect(calls[2]!.image?.equals(png)).toBe(true);
    expect(existsSync(path.join(assetsDir, "characters", character.id, "neutral.png"))).toBe(true);
    expect(existsSync(path.join(assetsDir, "characters", character.id, "talking.png"))).toBe(true);

    // „tired“ se negeneruje (není v generateExpressions) → vezme se z knihovny (neutral)
    const tired = await ext.character({ characterId: character.id, character, expression: "tired" });
    expect(tired.source).toBe("library");
    // limit 3 obrázků vyčerpán → další postava dostane zástupný obrázek
    const other = characters[1]!;
    const capped = await ext.character({ characterId: other.id, character: other, expression: "neutral" });
    expect(capped.source).toBe("builtin");
    expect(ext.warnings.some((w) => /Limit 3/.test(w))).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it("ExternalImageProvider: chyba služby → zástupný obrázek, render nespadne", async () => {
    const { app } = await createTestApp();
    const { world } = await app.snapshot();
    const { assetsDir, placeholderDir } = await libraryDirs();
    const failing: ImageClient = {
      name: "fake",
      generate: async () => {
        throw new Error("služba nedostupná");
      },
      edit: async () => {
        throw new Error("služba nedostupná");
      },
    };
    const ext = new ExternalImageProvider(new LocalAssetProvider({ assetsDir, placeholderDir }), failing, {
      style: "",
      generateExpressions: ["neutral"],
      maxImagesPerRun: 5,
    });
    const location = world.locations[0]!;
    const bg = await ext.background({ locationId: location.id, location, timeOfDay: "day" });
    expect(bg.source).toBe("builtin");
    expect(ext.warnings.some((w) => w.includes("služba nedostupná"))).toBe(true);
  });

  it("OpenAIImageClient: tvar požadavků na Images API (generations JSON, edits multipart s image[])", async () => {
    const png = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>`);
    const requests: { url: string; init: RequestInit }[] = [];
    const fake = async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return new Response(JSON.stringify({ data: [{ b64_json: png.toString("base64") }] }), { status: 200 });
    };
    const client = new OpenAIImageClient({ apiKey: "sk-test", model: "gpt-image-2", quality: "low" }, fake);

    const out = await client.generate({ prompt: "hřiště", size: "landscape", transparent: false });
    expect(out.equals(png)).toBe(true);
    expect(requests[0]!.url).toBe("https://api.openai.com/v1/images/generations");
    expect((requests[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-test");
    expect(JSON.parse(requests[0]!.init.body as string)).toMatchObject({
      model: "gpt-image-2",
      prompt: "hřiště",
      size: "1536x1024",
      quality: "low",
      background: "opaque",
      output_format: "png",
    });

    await client.edit({ prompt: "úsměv", image: png, size: "portrait", transparent: true });
    expect(requests[1]!.url).toBe("https://api.openai.com/v1/images/edits");
    const form = requests[1]!.init.body as FormData;
    expect(form.get("size")).toBe("1024x1536");
    expect(form.get("background")).toBe("transparent");
    expect(form.get("image[]")).toBeInstanceOf(Blob);

    const denied = new OpenAIImageClient({ apiKey: "sk-bad", model: "m", quality: "low" }, async () =>
      new Response(JSON.stringify({ error: { message: "Incorrect API key" } }), { status: 401 }),
    );
    await expect(denied.generate({ prompt: "x", size: "landscape", transparent: false })).rejects.toThrow(/401/);
    expect(() => new OpenAIImageClient({ apiKey: " ", model: "m", quality: "low" })).toThrow(/OPENAI_API_KEY/);
  });
});

describe("renderer: titulky", () => {
  it("toSrt píše časy ve formátu HH:MM:SS,mmm", () => {
    const srt = toSrt([{ id: "c1", start: 1.5, end: 62.25, speaker: "Bohouš", text: "Ahoj", lines: ["Ahoj"] }]);
    expect(srt).toContain("00:00:01,500 --> 00:01:02,250");
    expect(srt).toContain("Ahoj");
  });
});

describe.skipIf(!ffmpeg)("renderer: MP4 přes FFmpeg (lokální/testovací režim)", () => {
  const tolerance = (fps: number) => 1 / fps + 0.06;

  it("rychlý náhled: prvních N sekund v nízkém rozlišení, s obrazem, zvukem i titulky", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    const ep = await app.renderEpisodeVideo("ep-001", { preview: true }); // audio se doplní automaticky
    const p = app.config.visual.preview;
    const preview = ep.video!.preview!;
    expect(preview).toMatchObject({ path: "episodes/ep-001/preview.mp4", width: p.width, height: p.height, fps: p.fps, fromSeconds: 0 });
    expect(preview.durationSeconds).toBe(p.seconds);
    expect(ep.video!.full).toBeNull();
    expect(ep.production.status).not.toBe("produced");

    const file = path.join(dir, "output", preview.path);
    const info = await probeMp4(file);
    expect(info.durationSeconds).toBeCloseTo(p.seconds, 0);
    expect(Math.abs(info.durationSeconds - p.seconds)).toBeLessThan(tolerance(p.fps));
    const video = info.tracks.find((t) => t.handler === "vide")!;
    expect(video).toMatchObject({ width: p.width, height: p.height, codec: "avc1" });
    expect(info.tracks.some((t) => t.handler === "soun")).toBe(true);
    expect(info.tracks.some((t) => t.handler === "sbtl" || t.handler === "text")).toBe(true);
    expect(existsSync(path.join(dir, "output", ep.video!.planPath))).toBe(true);
  });

  it("celý díl: episode.mp4 má délku audia, storyboard a titulky; díl je vyrobený", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    await app.generateEpisodeAudio("ep-001");
    const stages: string[] = [];
    const ep: EpisodeScript = await app.renderEpisodeVideo("ep-001", { onProgress: (_f, stage) => stages.push(stage) });
    const total = ep.audio!.totalDurationSeconds;
    const full = ep.video!.full!;
    const v = app.config.visual.video;
    expect(full).toMatchObject({ path: "episodes/ep-001/episode.mp4", width: v.width, height: v.height, fps: v.fps, fromSeconds: 0 });
    expect(ep.production.status).toBe("produced");
    expect(ep.production.steps.map((s) => s.stage)).toEqual(["audio", "visual", "render", "qa_video"]);
    expect(new Set(stages).size).toBeGreaterThan(1);

    const out = path.join(dir, "output");
    const info = await probeMp4(path.join(out, full.path));
    expect(Math.abs(info.durationSeconds - total)).toBeLessThan(tolerance(v.fps));
    const video = info.tracks.find((t) => t.handler === "vide")!;
    expect(Math.abs(video.durationSeconds - total)).toBeLessThan(tolerance(v.fps));
    expect(video).toMatchObject({ width: v.width, height: v.height });
    const audio = info.tracks.find((t) => t.handler === "soun")!;
    expect(Math.abs(audio.durationSeconds - total)).toBeLessThan(0.1);

    const srt = await readFile(path.join(out, ep.video!.subtitlesPath!), "utf8");
    expect(srt.match(/-->/g)).toHaveLength(ep.video!.subtitles);
    expect(ep.video!.storyboard.length).toBeGreaterThan(ep.scenes.length);
    for (const f of ep.video!.storyboard) expect(existsSync(path.join(out, f.path))).toBe(true);
    expect(ep.video!.assets.builtin).toBeGreaterThan(0);
    expect(ep.video!.assets.placeholder).toBe(0);

    // Celá produkce: audio i video už existují → jen publikační balíček, pak čeká na schválení
    const report = await app.produceEpisode("ep-001");
    expect(report.episodes[0]!.steps.filter((s) => s.action === "done").map((s) => s.step)).toEqual(["package"]);
    expect((await app.getEpisode("ep-001")).video?.full?.renderedAt).toBe(full.renderedAt);
  });
});

describe("renderer: bez FFmpeg", () => {
  it("nedostupná střižna vrátí srozumitelnou chybu a díl nezmění", async () => {
    const { app } = await createTestApp({
      renderer: {
        name: "ffmpeg",
        check: async () => ({ ok: false, detail: "FFmpeg nenalezen" }),
        render: async () => {
          throw new Error("nemělo by se volat");
        },
      },
    });
    await app.closeRoundAndGenerate();
    await expect(app.renderEpisodeVideo("ep-001", { preview: true })).rejects.toMatchObject({ code: "renderer_unavailable" });
    const ep = (await app.snapshot()).episodes.find((e) => e.id === "ep-001")!;
    expect(ep.video).toBeNull();
  });
});

describe("visual: vestavěná kresba", () => {
  it("každá postava a lokace ze seedu se vykreslí do platného PNG bez popisků „zástupný“, všech 8 výrazů", async () => {
    const { app } = await createTestApp();
    const { world, characters } = await app.snapshot();
    const { characterSprite, backgroundArt, titleBackdrop, DESIGNED_CHARACTERS, DESIGNED_LOCATIONS } = await import("../src/visual/art");
    expect(DESIGNED_CHARACTERS.sort()).toEqual(characters.map((c) => c.id).sort());
    expect(DESIGNED_LOCATIONS.sort()).toEqual(world.locations.map((l) => l.id).sort());
    for (const c of characters) {
      for (const expression of ["neutral", "talking", "surprised", "tired", "happy", "angry", "worried", "sad"] as const) {
        const svg = characterSprite(c, c.id, expression);
        expect(svg).not.toMatch(/zástupn/i);
        const png = await svgToPng(svg);
        expect(imageSize(png)).toMatchObject({ width: 600, height: 900 });
      }
    }
    for (const l of world.locations) {
      const svg = backgroundArt(l, l.id);
      expect(svg).not.toMatch(/ZÁSTUPN|zástupn/);
      expect(imageSize(await svgToPng(svg))).toMatchObject({ width: 1920, height: 1080 });
    }
    expect(titleBackdrop(1920, 1080)).toContain("<defs>");
  });

  it("svislé video (9:16): pozadí i úvodní pozadí se vykreslí (resvg padá na prvcích s opacity mimo plátno)", async () => {
    const { app } = await createTestApp();
    const { world } = await app.snapshot();
    const { backgroundArt, titleBackdrop } = await import("../src/visual/art");
    for (const l of world.locations) expect(imageSize(await svgToPng(backgroundArt(l, l.id, 1080, 1920)))).toMatchObject({ width: 1080, height: 1920 });
    const doc = `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920" viewBox="0 0 1080 1920">${titleBackdrop(1080, 1920)}</svg>`;
    expect(imageSize(await svgToPng(doc))).toMatchObject({ width: 1080, height: 1920 });
    expect(backgroundArt(world.locations[0]!, world.locations[0]!.id)).not.toMatch(/ opacity=/);
  });

  it("neznámá postava a lokace dostanou obecnou kresbu z palety (stabilní podle id)", async () => {
    const { characterSprite, backgroundArt } = await import("../src/visual/art");
    const visual = { provider: null, referenceImages: [], palette: ["#8844aa", "#223344"], styleNotes: "", expressions: {}, heightScale: 1 };
    const a = characterSprite({ id: "nova-postava", canSpeak: true, visual }, "nova-postava", "happy");
    const b = characterSprite({ id: "nova-postava", canSpeak: true, visual }, "nova-postava", "happy");
    expect(a).toBe(b);
    expect(a).toContain("#8844aa");
    expect(imageSize(await svgToPng(a))).toMatchObject({ width: 600, height: 900 });
    const bg = backgroundArt({ id: "nova-lokace", visual: { background: null, variants: {}, palette: ["#334455", "#778899"] } }, "nova-lokace");
    expect(imageSize(await svgToPng(bg))).toMatchObject({ width: 1920, height: 1080 });
  });
});
