import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AudioManifestSchema,
  buildTimeline,
  classifySound,
  ElevenLabsProvider,
  encodeWav,
  lineKey,
  MockTTSProvider,
  monoFormat,
  parseWav,
  silencePcm,
  TTSError,
  type AudioConfig,
} from "../src/audio";
import { loadConfig } from "../src/config";
import type { Scene, Shot } from "../src/domain";
import { createTestApp } from "./helpers";

const settings: AudioConfig["timeline"] = {
  pauseBetweenLinesSec: 0.3,
  shotLeadInSec: 0.2,
  shotTailSec: 0.4,
  minShotSec: 1.5,
  respectScriptedShotDuration: false,
  introTailSec: 0.8,
  outroLeadSec: 0.8,
};

const shot = (shotNumber: number, lines: number, durationSec = 5): Shot => ({
  shotNumber,
  shotType: "medium",
  durationSec,
  characters: [],
  action: "",
  emotions: [],
  dialogue: Array.from({ length: lines }, (_, i) => ({ characterId: "trener-bohous", text: `Replika ${i}`, emotion: "", delivery: "" })),
  soundNotes: "",
  visualNotes: "",
});
const scene = (sceneNumber: number, shots: Shot[]): Scene => ({ sceneNumber, locationId: "satna", timeOfDay: "day", summary: "", shots });

describe("časová osa (buildTimeline)", () => {
  // Vzorkovací frekvence 1000 Hz → 1 vzorek = 1 ms, výsledky jdou snadno spočítat ručně.
  const sr = 1000;
  const episode = { scenes: [scene(1, [shot(1, 0, 4), shot(2, 2)]), scene(2, [shot(1, 1)])] };
  const lineFrames = new Map([
    [lineKey(1, 2, 0), 2000], // 2,0 s
    [lineKey(1, 2, 1), 1500], // 1,5 s
    [lineKey(2, 1, 0), 500], //  0,5 s → kratší než minShotSec
  ]);

  it("skládá úvod, záběry, repliky s pauzami a výzvu na konci", () => {
    const t = buildTimeline({ episode, sampleRate: sr, lineFrames, introFrames: 3000, outroFrames: 4000, settings });

    expect(t.intro).toEqual({ startFrame: 0, frames: 3000 });
    const [s1, s2] = t.scenes;
    // scéna 1 začíná po úvodu (3,0 s) + pauze (0,8 s)
    expect(s1!.startFrame).toBe(3800);
    // záběr 1 bez dialogu → délka ze scénáře (4 s)
    expect(s1!.shots[0]).toMatchObject({ startFrame: 3800, frames: 4000 });
    // záběr 2: lead-in 0,2 → replika 2,0 → pauza 0,3 → replika 1,5 → tail 0,4 = 4,4 s
    const sh2 = s1!.shots[1]!;
    expect(sh2.startFrame).toBe(7800);
    expect(sh2.lines.map((l) => l.startFrame)).toEqual([8000, 10300]);
    expect(sh2.frames).toBe(4400);
    expect(s1!.frames).toBe(8400);
    // scéna 2: replika 0,5 s → 0,2+0,5+0,4 = 1,1 s < min 1,5 s
    expect(s2!.startFrame).toBe(12200);
    expect(s2!.shots[0]!.lines[0]!.startFrame).toBe(12400);
    expect(s2!.frames).toBe(1500);
    // výzva: 0,8 s po konci poslední scény
    expect(t.outro).toEqual({ startFrame: 14500, frames: 4000 });
    expect(t.totalFrames).toBe(18500);
  });

  it("respectScriptedShotDuration prodlouží záběr na délku ze scénáře", () => {
    const t = buildTimeline({
      episode: { scenes: [scene(1, [shot(1, 1, 10)])] },
      sampleRate: sr,
      lineFrames: new Map([[lineKey(1, 1, 0), 2000]]),
      introFrames: null,
      outroFrames: null,
      settings: { ...settings, respectScriptedShotDuration: true },
    });
    expect(t.scenes[0]!.frames).toBe(10_000);
    expect(t.totalFrames).toBe(10_000);
  });

  it("replika bez klipu se přeskočí, záběr pak trvá podle scénáře", () => {
    const t = buildTimeline({ episode: { scenes: [scene(1, [shot(1, 1, 3)])] }, sampleRate: sr, lineFrames: new Map(), introFrames: null, outroFrames: null, settings });
    expect(t.scenes[0]!.shots[0]).toMatchObject({ frames: 3000, lines: [] });
  });
});

describe("WAV a mock TTS", () => {
  it("encodeWav/parseWav – délka přesně z hlavičky, i s dalšími chunky", () => {
    const fmt = monoFormat(24000);
    const wav = encodeWav(silencePcm(36000, fmt), fmt);
    expect(parseWav(wav)).toMatchObject({ sampleRate: 24000, channels: 1, frames: 36000, durationSeconds: 1.5 });

    // WAV s LIST chunkem mezi fmt a data (běžné u souborů z editorů)
    const list = Buffer.concat([Buffer.from("LIST"), Buffer.from([4, 0, 0, 0]), Buffer.from("INFO")]);
    const withList = Buffer.concat([wav.subarray(0, 36), list, wav.subarray(36)]);
    expect(parseWav(withList).frames).toBe(36000);
  });

  it("mock vrací tichý WAV s délkou podle počtu znaků a rychlosti hlasu", async () => {
    const mock = new MockTTSProvider({ sampleRate: 16000, charsPerSecond: 14 });
    const voice = { voiceId: null, description: "", language: "cs", speed: 1, stability: 0.5, similarityBoost: 0.75, styleExaggeration: 0, deliveryNotes: "" };
    const text = "x".repeat(140); // 10 s + 0,25 s
    const wav = parseWav(await mock.synthesize({ text, voice, speakerId: "a", emotion: "", delivery: "" }));
    expect(wav.durationSeconds).toBeCloseTo(10.25, 3);
    expect(wav.data.every((b) => b === 0)).toBe(true);
    const fast = parseWav(await mock.synthesize({ text, voice: { ...voice, speed: 1.2 }, speakerId: "a", emotion: "", delivery: "" }));
    expect(fast.durationSeconds).toBeLessThan(wav.durationSeconds);
  });
});

describe("zvukové studio v mock režimu (generateEpisodeAudio)", () => {
  async function episodeWithAudio() {
    const ctx = await createTestApp();
    await ctx.app.closeRoundAndGenerate();
    const ep = await ctx.app.generateEpisodeAudio("ep-002");
    return { ...ctx, ep };
  }

  it("zapíše startTimeSeconds a durationSeconds, které sedí na změřené klipy a pauzy", async () => {
    const { app, dir, ep } = await episodeWithAudio();
    const out = path.join(dir, "output");
    const pause = app.config.audio.timeline.pauseBetweenLinesSec;
    const duration = async (rel: string) => parseWav(await readFile(path.join(out, rel))).durationSeconds;
    // Osa je přesná na vzorky; ve scénáři jsou sekundy zaokrouhlené na ms, součty proto porovnáváme na ±5 ms.
    const SUM = 2;

    let previousEnd = ep.audio!.narration.find((n) => n.kind === "intro")!.durationSeconds;
    for (const s of ep.scenes) {
      // scény na sebe navazují bez mezer (po úvodu následuje nastavená pauza)
      expect(s.startTimeSeconds).toBeCloseTo(previousEnd + (s.sceneNumber === 1 ? app.config.audio.timeline.introTailSec : 0), SUM);
      expect(s.durationSeconds).toBeGreaterThan(0);
      // dialogová stopa scény má přesně délku scény
      expect(await duration(s.audioFilePath!)).toBeCloseTo(s.durationSeconds!, 3);
      for (const sh of s.shots) {
        expect(sh.startTimeSeconds).toBeGreaterThanOrEqual(s.startTimeSeconds!);
        const lines = sh.dialogue;
        for (const [i, line] of lines.entries()) {
          // délka repliky = změřená délka souboru
          // (časy se ukládají na ms – rozdíl do 1 ms je zaokrouhlení)
          expect(Math.abs(line.durationSeconds! - (await duration(line.audioFilePath!)))).toBeLessThanOrEqual(0.0011);
          if (i > 0) {
            const prev = lines[i - 1]!;
            expect(line.startTimeSeconds).toBeCloseTo(prev.startTimeSeconds! + prev.durationSeconds! + pause, SUM);
          }
        }
      }
      previousEnd = s.startTimeSeconds! + s.durationSeconds!;
    }

    const outro = ep.audio!.narration.find((n) => n.kind === "outro")!;
    expect(ep.audio!.totalDurationSeconds).toBeCloseTo(outro.startTimeSeconds + outro.durationSeconds, SUM);
    expect(await duration(ep.audio!.fullMixPath!)).toBeCloseTo(ep.audio!.totalDurationSeconds, 3);
    expect(ep.audio).toMatchObject({ provider: "mock", silent: true, targetDurationSeconds: 480 });

    // scénář s časováním je uložený v úložišti
    const stored = await app.getEpisode("ep-002");
    expect(stored.scenes[0]!.startTimeSeconds).toBe(ep.scenes[0]!.startTimeSeconds);
    expect(stored.production.steps.find((st) => st.stage === "audio")?.status).toBe("done");
  });

  it("audio-manifest.json obsahuje repliky, SFX a hudbu s duckingem", async () => {
    const { dir, ep } = await episodeWithAudio();
    const manifest = AudioManifestSchema.parse(JSON.parse(await readFile(path.join(dir, "output", ep.audio!.manifestPath), "utf8")));
    expect(manifest.tracks.dialogue).toHaveLength(ep.audio!.lines);
    expect(manifest.tracks.narration.map((n) => n.kind)).toEqual(["intro", "outro"]);
    expect(manifest.tracks.sfx.length).toBeGreaterThan(0);
    expect(manifest.tracks.music.length).toBeGreaterThan(0);
    expect(manifest.tracks.music.every((m) => m.ducking === true && m.endTimeSeconds > m.startTimeSeconds)).toBe(true);
    // ducking pokrývá veškeré mluvené slovo
    for (const d of manifest.tracks.dialogue) {
      expect(manifest.ducking.regions.some((r) => r.startTimeSeconds <= d.startTimeSeconds && r.endTimeSeconds >= d.endTimeSeconds)).toBe(true);
    }
    expect(manifest.shots.at(-1)!.endTimeSeconds).toBe(manifest.scenes.at(-1)!.endTimeSeconds);
  });

  it("opakované generování bere klipy z cache a dá stejnou časovou osu", async () => {
    const { app, ep } = await episodeWithAudio();
    const again = await app.generateEpisodeAudio("ep-002");
    expect(again.audio!.cachedLines).toBe(again.audio!.lines);
    expect(again.audio!.totalDurationSeconds).toBe(ep.audio!.totalDurationSeconds);
  });

  it("chybějící voiceId u ElevenLabs se ohlásí dřív, než se cokoli zavolá", async () => {
    let calls = 0;
    const provider = new ElevenLabsProvider({ apiKey: "test", modelId: "eleven_multilingual_v2", outputFormat: "wav_24000" }, async () => {
      calls++;
      return new Response(encodeWav(silencePcm(2400, monoFormat(24000)), monoFormat(24000)));
    });
    const { app } = await createTestApp({ tts: provider });
    await app.closeRoundAndGenerate();
    const chars = await app.getCharacters();
    chars.find((c) => c.id === "trener-bohous")!.voice.voiceId = null;
    await app.ctx.repo.commit({ characters: chars });

    await expect(app.generateEpisodeAudio("ep-002")).rejects.toThrow(/trener-bohous.*voiceId/);
    expect(calls).toBe(0);
    const ep = await app.getEpisode("ep-002");
    expect(ep.audio).toBeNull();
    expect(ep.production.steps.find((s) => s.stage === "audio")?.status).toBe("failed");
  });
});

describe("ElevenLabsProvider", () => {
  const voice = { voiceId: "voice-123", description: "", language: "cs", speed: 1.1, stability: 0.4, similarityBoost: 0.8, styleExaggeration: 0.2, deliveryNotes: "" };
  const req = { text: "Ahoj!", voice, speakerId: "trener-bohous", emotion: "radost", delivery: "", nextText: "Nazdar." };

  it("pošle správný požadavek a PCM zabalí do WAV", async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    const provider = new ElevenLabsProvider({ apiKey: "sk-test", modelId: "eleven_multilingual_v2", outputFormat: "pcm_24000" }, async (url, init) => {
      seen.push({ url, init });
      return new Response(Buffer.alloc(48000)); // 1 s surového PCM
    });
    const wav = parseWav(await provider.synthesize(req));
    expect(wav).toMatchObject({ sampleRate: 24000, durationSeconds: 1 });

    expect(seen[0]!.url).toBe("https://api.elevenlabs.io/v1/text-to-speech/voice-123?output_format=pcm_24000");
    expect((seen[0]!.init.headers as Record<string, string>)["xi-api-key"]).toBe("sk-test");
    const body = JSON.parse(seen[0]!.init.body as string);
    expect(body).toMatchObject({
      text: "Ahoj!",
      model_id: "eleven_multilingual_v2",
      next_text: "Nazdar.",
      voice_settings: { stability: 0.4, similarity_boost: 0.8, style: 0.2, speed: 1.1, use_speaker_boost: true },
    });
    expect(body.language_code).toBeUndefined(); // multilingual_v2 ho nepodporuje
  });

  it("u jiných modelů posílá language_code", async () => {
    let body: Record<string, unknown> = {};
    const provider = new ElevenLabsProvider({ apiKey: "k", modelId: "eleven_flash_v2_5", outputFormat: "wav_24000" }, async (_url, init) => {
      body = JSON.parse(init.body as string);
      return new Response(encodeWav(silencePcm(10, monoFormat(24000)), monoFormat(24000)));
    });
    await provider.synthesize(req);
    expect(body.language_code).toBe("cs");
  });

  it("při 429 zkusí znovu, při 404 skončí srozumitelnou chybou", async () => {
    let calls = 0;
    const waits: number[] = [];
    const provider = new ElevenLabsProvider(
      { apiKey: "k", modelId: "eleven_multilingual_v2", outputFormat: "wav_24000", maxRetries: 3 },
      async () => {
        calls++;
        if (calls < 3) return new Response('{"detail":{"message":"too many requests"}}', { status: 429, headers: { "retry-after": "2" } });
        return new Response(encodeWav(silencePcm(10, monoFormat(24000)), monoFormat(24000)));
      },
      async (ms) => {
        waits.push(ms);
      },
    );
    await provider.synthesize(req);
    expect(calls).toBe(3);
    expect(waits).toEqual([2000, 2000]);

    const notFound = new ElevenLabsProvider({ apiKey: "k", modelId: "m", outputFormat: "wav_24000" }, async () =>
      new Response('{"detail":{"status":"voice_not_found","message":"A voice with that ID was not found."}}', { status: 404 }),
    );
    await expect(notFound.synthesize(req)).rejects.toThrow(TTSError);
    await expect(notFound.synthesize(req)).rejects.toThrow(/trener-bohous.*voiceId/);
  });
});

describe("zvukový design", () => {
  it("rozliší hudbu, atmosféru a jednorázové efekty", () => {
    expect(classifySound("Úvodní znělka")).toBe("music");
    expect(classifySound("tichý hudební podkres")).toBe("music");
    expect(classifySound("krátký hudební akcent")).toBe("one-shot");
    expect(classifySound("ranní ptáci")).toBe("ambience");
    expect(classifySound("vrznutí dveří")).toBe("one-shot");
    expect(classifySound("bez hudby")).toBe("music-stop");
  });

  it("konfigurace config/audio.json je validní", () => {
    expect(loadConfig({}).audio.timeline.pauseBetweenLinesSec).toBe(0.3);
  });
});

