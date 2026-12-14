import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MockTTSProvider, type TTSProvider } from "../src/audio";
import { deriveStage, isStepDone, type EpisodeFacts } from "../src/automation";
import type { EpisodeScript, PipelineRun } from "../src/domain";
import {
  buildChapters,
  buildPackageContent,
  DryRunPublisher,
  fitTags,
  formatChapters,
  tagsLength,
  ytTimestamp,
  YouTubePublisher,
  YT_LIMITS,
  type PublicationPackage,
} from "../src/publisher";
import { createVideoRenderer, findFfmpeg, type VideoRenderer } from "../src/renderer";
import { createTestApp, SEED_ROUND } from "./helpers";

const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");
const e2e = ffmpeg ? it : it.skip;

/** Díl ep-001 s namluveným (mock) audiem – skutečná časová osa scén bez FFmpeg. */
async function episodeWithAudio() {
  const t = await createTestApp();
  await t.app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 });
  await t.app.closeRoundAndGenerate();
  const episode = await t.app.generateEpisodeAudio("ep-001");
  const [world, characters] = await Promise.all([t.app.ctx.repo.getWorld(), t.app.getCharacters()]);
  const round = await t.app.ctx.repo.getRound(episode.basedOn.roundId);
  return { ...t, episode, world, characters, round, settings: t.app.config.publish.settings };
}

describe("publisher: kapitoly z časové osy scén", () => {
  it("časové značky ve formátu YouTube", () => {
    expect(ytTimestamp(0)).toBe("0:00");
    expect(ytTimestamp(9.99)).toBe("0:09");
    expect(ytTimestamp(65)).toBe("1:05");
    expect(ytTimestamp(3723)).toBe("1:02:03");
  });

  it("0:00 na začátku, vzestupně, každá ≥ 10 s, lokace sloučené, na konci hlasování", async () => {
    const { episode, world, settings } = await episodeWithAudio();
    const list = buildChapters(episode, world, settings.chapters);
    const ch = list.chapters;

    expect(list.measured).toBe(true);
    expect(list.valid).toBe(true);
    expect(ch.length).toBeGreaterThanOrEqual(3);
    expect(ch[0]).toMatchObject({ startTimeSeconds: 0, timestamp: "0:00" });
    for (let i = 1; i < ch.length; i++) {
      expect(ch[i]!.startTimeSeconds).toBeGreaterThan(ch[i - 1]!.startTimeSeconds);
      // sousední dějové bloky nejsou na stejné lokaci (ty se slučují)
      if (ch[i]!.kind === "story" && ch[i - 1]!.kind === "story") expect(ch[i]!.locationId).not.toBe(ch[i - 1]!.locationId);
    }
    for (const c of ch) {
      expect(c.durationSeconds).toBeGreaterThanOrEqual(settings.chapters.minChapterSec);
      expect(c.title.length).toBeLessThanOrEqual(settings.chapters.maxTitleChars + 20);
      expect(c.title).not.toMatch(/[<>]/);
    }
    // Kapitoly pokrývají celý díl bez mezer
    const total = episode.audio!.totalDurationSeconds;
    expect(ch.at(-1)!.startTimeSeconds + ch.at(-1)!.durationSeconds).toBeCloseTo(total, 1);
    for (let i = 1; i < ch.length; i++) expect(ch[i]!.startTimeSeconds).toBeCloseTo(ch[i - 1]!.startTimeSeconds + ch[i - 1]!.durationSeconds, 3);

    // Hlasovací výzva je poslední kapitola a začíná se závěrečnou výzvou vypravěče
    const outro = episode.audio!.narration.find((n) => n.kind === "outro");
    expect(ch.at(-1)).toMatchObject({ kind: "vote" });
    if (outro) expect(ch.at(-1)!.startTimeSeconds).toBeCloseTo(outro.startTimeSeconds, 3);
    // Všechny scény jsou v nějaké kapitole
    expect(ch.flatMap((c) => c.sceneNumbers).sort((a, b) => a - b)).toEqual(episode.scenes.map((s) => s.sceneNumber));

    for (const line of formatChapters(list).split("\n")) expect(line).toMatch(/^\d+:\d{2}(:\d{2})? \S/);
  });

  it("bez audia kapitoly odhadne ze stopáže záběrů (náhled v UI)", async () => {
    const { app } = await createTestApp();
    const { episode } = await app.closeRoundAndGenerate();
    const [world, characters] = await Promise.all([app.ctx.repo.getWorld(), app.getCharacters()]);
    const content = buildPackageContent({ episode, world, characters, round: null, settings: app.config.publish.settings });
    expect(content.chapters.measured).toBe(false);
    expect(content.chapters.chapters[0]!.timestamp).toBe("0:00");
    expect(content.metadata.title.length).toBeGreaterThan(0);
  });
});

describe("publisher: metadata a klipy", () => {
  it("název, popis se shrnutím hlasování, kasy a milníků; limity YouTube", async () => {
    const { episode, world, characters, round, settings } = await episodeWithAudio();
    const { metadata: m, chapters, clips } = buildPackageContent({ episode, world, characters, round, settings });

    expect(m.title).toContain(episode.title);
    expect(m.title).toContain("HC Offside");
    expect(m.title.length).toBeLessThanOrEqual(YT_LIMITS.title);
    expect(m.description.length).toBeLessThanOrEqual(YT_LIMITS.description);
    for (const text of [m.title, m.description, ...m.titleVariants]) expect(text).not.toMatch(/[<>]/);

    // Hlasování: vítěz B s procenty
    expect(m.vote).toMatchObject({ winner: { optionId: "B" }, outcome: "funded" });
    expect(m.description).toContain("CO ROZHODLI FANOUŠCI");
    expect(m.description).toMatch(/✔ B\) .+ – \d+ %/);
    // Kasa a milníky (seed: 120 + hlas 1 + boost 5 + prodej Ivana 150 = 276)
    expect(m.treasury?.balanceAfterDecision).toBe(world.treasury.balance);
    expect(m.description).toContain(`KLUBOVÁ KASA: ${world.treasury.balance}`);
    expect(m.description).toContain("Nové dresy"); // milník odemčený v tomto kole
    // Kapitoly v popisu = YouTube je rozpozná
    expect(m.description).toContain(formatChapters(chapters));
    // Výzva k dalšímu hlasování
    expect(m.description).toContain(episode.nextVote.question);
    for (const h of settings.metadata.hashtags) expect(m.description).toContain(h);

    expect(tagsLength(m.tags)).toBeLessThanOrEqual(YT_LIMITS.tags);
    expect(m.tags).toContain("HC Offside");
    expect(m.social.short.length).toBeLessThanOrEqual(280);
    expect(m.social.community).toContain(episode.nextVote.question);

    // Klipy: v mezích délky, nepřekrývají se, uvnitř dílu
    expect(clips.length).toBeGreaterThan(0);
    const total = episode.audio!.totalDurationSeconds;
    const sorted = [...clips].sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
    for (const c of clips) {
      expect(c.durationSeconds).toBeGreaterThanOrEqual(settings.clips.minSec - 0.01);
      expect(c.durationSeconds).toBeLessThanOrEqual(settings.clips.maxSec + 0.01);
      expect(c.startTimeSeconds).toBeGreaterThanOrEqual(0);
      expect(c.endTimeSeconds).toBeLessThanOrEqual(total + 0.01);
      expect(c.score).toBeGreaterThan(0);
    }
    for (let i = 1; i < sorted.length; i++) expect(sorted[i]!.startTimeSeconds).toBeGreaterThanOrEqual(sorted[i - 1]!.endTimeSeconds);
    expect(clips.map((c) => c.id)).toEqual(clips.map((_, i) => `clip-${String(i + 1).padStart(2, "0")}`));
  });

  it("tagy podle pravidel YouTube: max 500 znaků, bez duplicit a jednoznakových", () => {
    const raw = ["hokej", "Hokej", "x", "a".repeat(120), ...Array.from({ length: 80 }, (_, i) => `dlouhý tag číslo ${i}`)];
    const tags = fitTags(raw);
    expect(tagsLength(tags)).toBeLessThanOrEqual(500);
    expect(tags.filter((t) => t.toLowerCase() === "hokej")).toHaveLength(1);
    expect(tags).not.toContain("x");
    expect(tags.every((t) => t.length <= 100)).toBe(true);
  });
});

describe("automatizace: odvození fáze z faktů", () => {
  const run = (over: Partial<PipelineRun> = {}): PipelineRun => ({
    id: "run-ep-001",
    episodeNumber: 2,
    episodeId: "ep-001",
    roundId: null,
    stage: "draft",
    steps: {},
    failure: null,
    approval: null,
    publication: null,
    history: [],
    createdAt: "",
    updatedAt: "",
    ...over,
  });
  const facts = (over: Partial<EpisodeFacts> = {}): EpisodeFacts => ({
    episodeNumber: 2,
    round: null,
    episode: { id: "ep-001" } as EpisodeScript,
    audioReady: true,
    videoReady: true,
    packageFingerprint: "fp1",
    currentFingerprint: "fp1",
    run: run(),
    requireApproval: true,
    dryRun: true,
    ...over,
  });
  const approval = (fp = "fp1") => ({ status: "approved" as const, by: "redakce", note: null, at: "", packageFingerprint: fp });
  const publication = (dryRun: boolean, fp = "fp1") => ({
    publisher: dryRun ? "dry-run" : "youtube",
    dryRun,
    at: "",
    packageFingerprint: fp,
    url: null,
    externalId: null,
    receiptPath: null,
    note: "",
  });

  it("draft → script → audio → video → balíček → schválení → publikace", () => {
    expect(deriveStage(facts({ episode: null, audioReady: false, videoReady: false, packageFingerprint: null }))).toBe("draft");
    expect(deriveStage(facts({ audioReady: false, videoReady: false, packageFingerprint: null }))).toBe("script_ready");
    expect(deriveStage(facts({ videoReady: false, packageFingerprint: null }))).toBe("audio_ready");
    expect(deriveStage(facts({ packageFingerprint: null }))).toBe("video_ready");
    expect(deriveStage(facts())).toBe("awaiting_approval");
    expect(deriveStage(facts({ run: run({ approval: approval() }) }))).toBe("approved");
    expect(deriveStage(facts({ run: run({ approval: approval(), publication: publication(true) }) }))).toBe("published");
  });

  it("schválení platí jen pro stejný balíček; v dry-run lze schvalování vypnout, naostro nikdy", () => {
    // nové video → nový otisk → staré schválení neplatí
    expect(deriveStage(facts({ currentFingerprint: "fp2", packageFingerprint: "fp2", run: run({ approval: approval("fp1") }) }))).toBe("awaiting_approval");
    expect(deriveStage(facts({ requireApproval: false }))).toBe("approved");
    expect(deriveStage(facts({ requireApproval: false, dryRun: false }))).toBe("awaiting_approval");
  });

  it("dry-run publikace neplatí naostro, živá publikace platí natrvalo", () => {
    const dry = run({ approval: approval(), publication: publication(true) });
    expect(deriveStage(facts({ dryRun: false, run: dry }))).toBe("approved");
    const live = run({ approval: approval(), publication: publication(false) });
    expect(deriveStage(facts({ dryRun: false, currentFingerprint: "fp9", packageFingerprint: null, run: live }))).toBe("published");
  });

  it("chyba kroku se ukazuje, dokud krok nedoběhne", () => {
    const failure = { step: "video" as const, reason: "FFmpeg spadl", code: null, at: "", attempt: 1 };
    expect(deriveStage(facts({ videoReady: false, packageFingerprint: null, run: run({ failure }) }))).toBe("failed");
    expect(deriveStage(facts({ packageFingerprint: null, run: run({ failure }) }))).toBe("video_ready");
    expect(isStepDone("package", facts({ packageFingerprint: "staré" }))).toBe(false);
  });
});

describe("publisher: YouTube adaptér (bez sítě)", () => {
  const KiB = 1024;
  const settingsOf = async () => (await createTestApp()).app.config.publish.settings;

  async function fixture() {
    const out = await mkdtemp(path.join(os.tmpdir(), "hc-offside-yt-"));
    const dir = path.join(out, "episodes", "ep-001");
    await mkdir(path.join(dir, "publish"), { recursive: true });
    const video = Buffer.alloc(600 * KiB, 7);
    for (let i = 0; i < video.length; i += 997) video[i] = i % 251;
    await writeFile(path.join(dir, "episode.mp4"), video);
    await writeFile(path.join(dir, "publish", "thumbnail.png"), Buffer.from("png"));
    await writeFile(path.join(dir, "subtitles.srt"), "1\n00:00:00,000 --> 00:00:01,000\nAhoj\n");
    const pkg = {
      episodeId: "ep-001",
      episodeNumber: 2,
      fingerprint: "fp-yt",
      metadata: { title: "Díl 2", description: "Popis", tags: ["hokej"], language: "cs" },
      files: { dir: "episodes/ep-001/publish", video: "episodes/ep-001/episode.mp4", subtitles: "episodes/ep-001/subtitles.srt", thumbnail: "episodes/ep-001/publish/thumbnail.png", review: "" },
    } as unknown as PublicationPackage;
    return { out, video, pkg, input: { pkg, episode: {} as EpisodeScript, outputRoot: out, now: new Date().toISOString() } };
  }

  /** Falešné YouTube API: resumable upload po blocích, jednou 503 uprostřed. */
  function fakeYouTube(total: number) {
    const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
    const received: Buffer[] = [];
    let have = 0;
    let failedOnce = false;
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
    const fetchImpl = async (url: string, init: RequestInit): Promise<Response> => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ method: init.method ?? "GET", url, headers, body: init.body });
      if (url.startsWith("https://oauth2.googleapis.com/token")) return json(200, { access_token: "at-123", expires_in: 3599 });
      if (url.includes("/upload/youtube/v3/videos?uploadType=resumable")) return json(200, {}, { location: "https://upload.test/session-1" });
      if (url === "https://upload.test/session-1") {
        const range = headers["content-range"]!;
        if (range.startsWith("bytes */")) return new Response(null, { status: 308, headers: have ? { range: `bytes=0-${have - 1}` } : {} });
        const [, s, e] = /bytes (\d+)-(\d+)\//.exec(range)!;
        if (Number(s) > 0 && !failedOnce) {
          failedOnce = true;
          return json(503, { error: { message: "backendError" } });
        }
        expect(Number(s)).toBe(have);
        received.push(Buffer.from(init.body as Uint8Array));
        have = Number(e) + 1;
        return have === total ? json(201, { id: "vid-123", kind: "youtube#video" }) : new Response(null, { status: 308, headers: { range: `bytes=0-${have - 1}` } });
      }
      if (url.includes("/thumbnails/set") || url.includes("/captions")) return json(200, {});
      return json(404, { error: { message: `neznámé ${url}` } });
    };
    return { calls, received: () => Buffer.concat(received), fetchImpl };
  }

  it("bez přihlašovacích údajů: check() řekne, co chybí, a nic se neodešle", async () => {
    const yt = new YouTubePublisher({ clientId: null, clientSecret: null, refreshToken: null }, await settingsOf(), async () => {
      throw new Error("síť se nemá volat");
    });
    const c = await yt.check();
    expect(c.ok).toBe(false);
    expect(c.missing).toHaveLength(3);
    const { input } = await fixture();
    await expect(yt.publish(input)).rejects.toThrow(/YOUTUBE_CLIENT_ID/);
  });

  it("resumable upload po 256 KiB, obnova po 503, náhled, titulky; opakování nenahraje znovu", async () => {
    const settings = await settingsOf();
    const { out, video, pkg, input } = await fixture();
    const api = fakeYouTube(video.length);
    const sleeps: number[] = [];
    const creds = { clientId: "cid", clientSecret: "secret", refreshToken: "rt" };
    const yt = new YouTubePublisher(creds, settings, api.fetchImpl, async (ms) => void sleeps.push(ms), { chunkSizeBytes: 256 * KiB });

    const outcome = await yt.publish(input);
    expect(outcome).toMatchObject({ url: "https://www.youtube.com/watch?v=vid-123", externalId: "vid-123", warnings: [] });
    expect(api.received().equals(video)).toBe(true);
    expect(sleeps.length).toBeGreaterThan(0); // 503 → čekání a pokračování

    const token = api.calls.find((c) => c.url.includes("oauth2"))!;
    expect(String(token.body)).toContain("grant_type=refresh_token");
    const insert = api.calls.find((c) => c.url.includes("uploadType=resumable"))!;
    expect(insert.headers["x-upload-content-length"]).toBe(String(video.length));
    expect(insert.headers["x-upload-content-type"]).toBe("video/mp4");
    expect(insert.headers.authorization).toBe("Bearer at-123");
    const resource = JSON.parse(String(insert.body));
    expect(resource.status).toMatchObject({ privacyStatus: "private", containsSyntheticMedia: true, selfDeclaredMadeForKids: false });
    expect(resource.snippet).toMatchObject({ title: "Díl 2", defaultLanguage: "cs" });

    const chunks = api.calls.filter((c) => c.url === "https://upload.test/session-1" && !c.headers["content-range"]!.startsWith("bytes */"));
    for (const c of chunks.slice(0, -1)) expect(Number(c.headers["content-length"]) % (256 * KiB)).toBe(0);
    expect(api.calls.some((c) => c.url.includes("/thumbnails/set?videoId=vid-123"))).toBe(true);
    const captions = api.calls.find((c) => c.url.includes("/captions"))!;
    expect(captions.headers["content-type"]).toMatch(/^multipart\/related; boundary=/);

    const state = JSON.parse(await readFile(path.join(out, outcome.receiptPath!), "utf8"));
    expect(state).toMatchObject({ videoId: "vid-123", packageFingerprint: "fp-yt", thumbnail: "done", captions: "done" });

    // Opakované spuštění: video už je nahrané → žádný nový upload (jen token)
    const before = api.calls.length;
    const again = await yt.publish(input);
    expect(again.externalId).toBe("vid-123");
    expect(api.calls.slice(before).map((c) => c.url)).toEqual(["https://oauth2.googleapis.com/token"]);

    // Jiný balíček u už nahraného dílu → odmítne (duplicitní video)
    await expect(yt.publish({ ...input, pkg: { ...pkg, fingerprint: "jiný" } })).rejects.toThrow(/duplicitní/);
  });
});

/** TTS, které prvních `failures` replik selže (výpadek služby). */
function flakyTts(failures: { n: number }): TTSProvider {
  const mock = new MockTTSProvider({ sampleRate: 22050, charsPerSecond: 14 });
  return {
    name: "mock",
    silent: true,
    cacheKey: mock.cacheKey,
    checkVoice: () => null,
    synthesize: async (req) => {
      if (failures.n > 0) {
        failures.n--;
        throw new Error("TTS služba neodpovídá (503)");
      }
      return mock.synthesize(req);
    },
  };
}

describe("automatizace: stav běhu, chyby a opakování", () => {
  it("render není v prostředí k dispozici (ukázka v prohlížeči, chybí FFmpeg) → krok čeká, díl neselže", async () => {
    const detail = "Render videa (FFmpeg) tady neběží.";
    const renderer = {
      name: "ffmpeg",
      check: async () => ({ ok: false, detail }),
      render: async () => {
        throw new Error("nemá se volat");
      },
    };
    const { app } = await createTestApp({ renderer });
    await app.closeRoundAndGenerate({ trigger: "test" });

    const manual = await app.runPipeline({ episodeId: "ep-001", trigger: "ui" });
    expect(manual.ok).toBe(true); // ruční běh jen vysvětlí, proč se dál nejde
    const steps = manual.episodes[0]!.steps;
    expect(steps.map((s) => [s.step, s.action])).toEqual([
      ["audio", "done"],
      ["video", "blocked"],
    ]);
    expect(steps[1]!.note).toContain(detail);
    const view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("audio_ready");
    expect(view.failure).toBeNull();
    expect((await app.runs.get(1))!.steps.video?.attempts ?? 0).toBe(0);

    // Plánovač / CI na chybějící nástroj upozorní (exit code), pořád bez „selhaného“ dílu.
    const auto = await app.runPipeline({ trigger: "scheduler" });
    expect(auto.ok).toBe(false);
    expect(auto.episodes[0]!.steps.at(-1)).toMatchObject({ step: "video", action: "blocked" });
    expect((await app.pipelineView("ep-001")).stage).toBe("audio_ready");
  });

  it("selhaný krok → stav failed s krokem a důvodem; automat po maxAttempts přestane, retry pokračuje", async () => {
    const failures = { n: 100 };
    const { app } = await createTestApp({ tts: flakyTts(failures) });
    await app.closeRoundAndGenerate({ trigger: "test" });

    const r1 = await app.runPipeline({ until: "audio_ready", trigger: "scheduler" });
    expect(r1.ok).toBe(false);
    expect(r1.episodes[0]!.steps.at(-1)).toMatchObject({ step: "audio", action: "failed" });
    let view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("failed");
    expect(view.failure).toMatchObject({ step: "audio", attempt: 1 });
    expect(view.failure!.reason).toMatch(/TTS služba neodpovídá/);
    expect(view.steps.find((s) => s.step === "script")).toMatchObject({ done: true, status: "done" });

    // Automatické běhy: max 3 pokusy, pak „blocked“ (nezasekne CI ani nepálí kredity)
    await app.runPipeline({ until: "audio_ready", trigger: "scheduler" });
    await app.runPipeline({ until: "audio_ready", trigger: "scheduler" });
    const blocked = await app.runPipeline({ until: "audio_ready", trigger: "scheduler" });
    expect(blocked.episodes[0]!.steps.at(-1)).toMatchObject({ step: "audio", action: "blocked" });
    expect((await app.runs.get(1))!.steps.audio).toMatchObject({ attempts: 3, consecutiveFailures: 3, status: "failed" });

    // Služba zase běží → ruční retry zopakuje jen selhaný krok
    failures.n = 0;
    const retried = await app.runPipeline({ episodeId: "ep-001", until: "audio_ready", retry: true, trigger: "cli" });
    expect(retried.ok).toBe(true);
    view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("audio_ready");
    expect(view.failure).toBeNull();
    const run = (await app.ctx.repo.listRuns()).find((r) => r.episodeNumber === 1)!;
    expect(run.steps.audio).toMatchObject({ status: "done", attempts: 4, consecutiveFailures: 0 });
    expect(run.history.filter((h) => h.step === "audio").map((h) => h.event)).toEqual(["started", "failed", "started", "failed", "started", "failed", "started", "done"]);
  });

  it("nepovedené uzavření kola/scénáře se zapíše k dílu a kolo zůstane otevřené", async () => {
    const { app } = await createTestApp({
      generator: {
        mode: "claude",
        generate: async () => {
          throw new Error("Claude: přetížení");
        },
      },
      config: { fallbackOnError: false },
    });
    await expect(app.closeRoundAndGenerate({ trigger: "test" })).rejects.toThrow(/přetížení/);
    const view = await app.pipelineView("ep-001");
    expect(view.stage).toBe("failed");
    expect(view.failure).toMatchObject({ step: "script" });
    expect((await app.ctx.repo.getRound(SEED_ROUND))!.status).toBe("open");
  });

  e2e(
    "run-pipeline → čeká na schválení → schválit → DryRunPublisher; selhaný render se zopakuje bez nového audia",
    async () => {
      // Střižna selže při prvním renderu celého dílu
      let real: VideoRenderer | null = null;
      let renderFailures = 1;
      const flaky: VideoRenderer = {
        name: "ffmpeg",
        check: () => real!.check(),
        render: async (job) => {
          if (renderFailures-- > 0) throw new Error("FFmpeg: došla paměť");
          return real!.render(job);
        },
      };
      const { app, dir } = await createTestApp({ renderer: flaky });
      real = createVideoRenderer(app.config);
      await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 });

      // 1) Uzavření kola + audio + selhaný render
      const r1 = await app.runPipeline({ closeNow: true, trigger: "test" });
      expect(r1.closed).toMatchObject({ roundId: SEED_ROUND, episodeId: "ep-001" });
      expect(r1.ok).toBe(false);
      let view = await app.pipelineView("ep-001");
      expect(view).toMatchObject({ stage: "failed", failure: { step: "video", reason: "FFmpeg: došla paměť" } });
      const audioAt = (await app.getEpisode("ep-001")).audio!.generatedAt;

      // 2) Retry: audio zůstane, dorenderuje se video a připraví balíček → čeká na schválení
      const r2 = await app.retryEpisode("ep-001", { trigger: "test" });
      expect(r2.ok).toBe(true);
      const steps = r2.episodes[0]!.steps;
      expect(steps.find((s) => s.step === "audio")!.action).toBe("skipped");
      expect(steps.filter((s) => s.action === "done").map((s) => s.step)).toEqual(["video", "package"]);
      expect(steps.at(-1)).toMatchObject({ step: "approval", action: "waiting" });
      const ep = await app.getEpisode("ep-001");
      expect(ep.audio!.generatedAt).toBe(audioAt);
      view = await app.pipelineView("ep-001");
      expect(view.stage).toBe("awaiting_approval");

      // Balíček na disku
      const pub = path.join(dir, "output", "episodes", "ep-001", "publish");
      for (const f of ["package.json", "title.txt", "description.txt", "tags.txt", "chapters.txt", "social.md", "quality-report.md", "review.md", "thumbnail.png"]) {
        expect(existsSync(path.join(pub, f)), f).toBe(true);
      }
      // Krátké klipy (krok 6): episodes/<id>/clips – 16:9, 9:16, titulky a popisek
      const clipsDir = path.join(dir, "output", "episodes", "ep-001", "clips");
      for (const f of ["clips.json", "clip-01.mp4", "clip-01.vertical.mp4", "clip-01.srt", "clip-01.vtt", "clip-01.txt"]) {
        expect(existsSync(path.join(clipsDir, f)), f).toBe(true);
      }
      const pkg = JSON.parse(await readFile(path.join(pub, "package.json"), "utf8")) as PublicationPackage;
      expect(pkg.chapters.chapters[0]!.timestamp).toBe("0:00");
      expect(pkg.quality.checks.find((c) => c.id === "video.duration")!.status).toBe("pass");
      expect(pkg.quality.checks.find((c) => c.id === "audio.voice")).toMatchObject({ status: "warn", blocksLive: true }); // mock hlasy
      expect(pkg.quality.liveReady).toBe(false);

      // 3) Idempotence: další běh nic nepřegeneruje
      const renderedAt = ep.video!.full!.renderedAt;
      const r3 = await app.runPipeline({ trigger: "test" });
      expect(r3.episodes[0]!.steps.filter((s) => s.action === "done")).toHaveLength(0);
      expect((await app.getEpisode("ep-001")).video!.full!.renderedAt).toBe(renderedAt);

      // 4) Publikace bez schválení se odmítne a stav běhu nezmění
      await expect(app.publishEpisode("ep-001", { trigger: "test" })).rejects.toMatchObject({ code: "approval_required" });
      expect((await app.pipelineView("ep-001")).stage).toBe("awaiting_approval");

      // 5) Schválení → DryRunPublisher
      view = await app.approveEpisode("ep-001", { by: "Redakce", note: "OK", trigger: "test" });
      expect(view.stage).toBe("approved");
      const r4 = await app.runPipeline({ trigger: "test" });
      expect(r4.episodes[0]).toMatchObject({ before: "approved", after: "published" });
      view = await app.pipelineView("ep-001");
      expect(view.publication).toMatchObject({ publisher: "dry-run", dryRun: true, valid: true });
      expect(view.stageLabel).toMatch(/dry-run/);
      const receipt = JSON.parse(await readFile(path.join(dir, "output", view.publication!.receiptPath!), "utf8"));
      expect(receipt).toMatchObject({ mode: "dry-run", uploaded: false, episodeId: "ep-001", privacyStatus: "private" });
      const sent = receipt.wouldSend.map((s: { step: string }) => s.step).join(" | ");
      for (const step of ["token", "videos.insert", "thumbnails.set", "captions.insert"]) expect(sent).toContain(step);

      // Záznam běhu v úložišti
      const run = (await app.ctx.repo.listRuns()).find((r) => r.episodeNumber === 1)!;
      expect(run).toMatchObject({ stage: "published", episodeId: "ep-001", roundId: SEED_ROUND });
      expect(run.approval).toMatchObject({ status: "approved", by: "Redakce", packageFingerprint: pkg.fingerprint });
      expect(run.history.map((h) => h.event)).toEqual(expect.arrayContaining(["failed", "approved", "published"]));
      expect((await app.getEpisode("ep-001")).production.steps.map((s) => s.stage)).toEqual(["audio", "visual", "render", "qa_video", "package", "qa_package", "publish"]);

      // 6) Naostro (DRY_RUN=false): dry-run publikace neplatí, mock hlasy publikaci zablokují dřív, než se cokoli odešle
      app.config.publish.dryRun = false;
      expect((await app.pipelineView("ep-001")).stage).toBe("approved");
      await expect(app.publishEpisode("ep-001", { trigger: "test" })).rejects.toMatchObject({ code: "quality_blocked" });
      expect((await app.pipelineView("ep-001")).failure).toMatchObject({ step: "publish", code: "quality_blocked" });
      app.config.publish.dryRun = true;
      expect((await app.pipelineView("ep-001")).stage).toBe("published");

      // 7) Souborový zámek: souběžný run-pipeline z jiného procesu se odmítne
      await writeFile(path.join(dir, ".pipeline.lock"), JSON.stringify({ pid: process.pid, host: os.hostname(), startedAt: new Date().toISOString(), trigger: "cron" }));
      await expect(app.runPipeline({ trigger: "test" })).rejects.toMatchObject({ code: "pipeline_busy" });
    },
    240_000,
  );

  it("DryRunPublisher je výchozí a nic nenahrává", async () => {
    const { app } = await createTestApp();
    const p = app.publisher();
    expect(p).toBeInstanceOf(DryRunPublisher);
    expect(p.dryRun).toBe(true);
    expect((await p.check()).ok).toBe(true);
    const status = await app.pipelineStatus();
    expect(status).toMatchObject({ mode: "dry-run", requireApproval: true });
    expect(status.runs.map((r) => r.stage)).toEqual(["draft"]);
  });
});
