import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  AudioManifestSchema,
  emotionShape,
  installPiper,
  moodForMusic,
  musicLoop,
  parseWav,
  piperAsset,
  piperStatus,
  PiperProvider,
  sfxForDescription,
  sfxSound,
  type PiperOptions,
} from "../src/audio";
import { findFfmpeg } from "../src/renderer/ffmpeg";
import { createTestApp } from "./helpers";

const FAKE = path.resolve("tests/fixtures/fake-piper.mjs");
const voice = { voiceId: null, stability: 0.5, similarity: 0.75, style: 0, speed: 1 } as never;

function peak(a: Float32Array): number {
  let m = 0;
  for (const v of a) m = Math.max(m, Math.abs(v));
  return m;
}

function rms(buf: Buffer): number {
  const { data } = parseWav(buf);
  let sum = 0;
  const n = data.length / 2;
  for (let i = 0; i < n; i++) sum += (data.readInt16LE(i * 2) / 32768) ** 2;
  return Math.sqrt(sum / n);
}

async function fakePiper(overrides: Partial<PiperOptions> = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "piper-test-"));
  const log = path.join(dir, "args.jsonl");
  process.env.FAKE_PIPER_LOG = log;
  const provider = new PiperProvider({
    command: [process.execPath, FAKE],
    modelPath: path.join(dir, "cs_CZ-jirka-medium.onnx"),
    voicesDir: dir,
    ffmpegPath: null,
    sampleRate: 24000,
    timeoutSec: 20,
    noiseScale: 0.667,
    noiseW: 0.8,
    sentenceSilenceSec: 0.15,
    voices: { "brankar-ivan": { pitch: -4, formant: "preserved", lengthScale: 1.2, gainDb: 0 } },
    ...overrides,
  });
  const calls = async () =>
    (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { args: string[]; text: string });
  return { provider, calls, dir };
}

describe("Piper – offline české hlasy", () => {
  it("pošle text na stdin, model a tempo v argumentech; výstup převzorkuje na 24 kHz", async () => {
    const { provider, calls } = await fakePiper();
    const wav = await provider.synthesize({ text: "Dneska  to\nvyhrajem!", voice, speakerId: "brankar-ivan", emotion: "", delivery: "" });
    const info = parseWav(wav);
    expect(info.sampleRate).toBe(24000);
    expect(info.channels).toBe(1);
    expect(rms(wav)).toBeGreaterThan(0.05); // skutečný zvuk, ne ticho
    const [call] = await calls();
    expect(call!.text).toBe("Dneska to vyhrajem!\n");
    const arg = (n: string) => call!.args[call!.args.indexOf(n) + 1];
    expect(arg("--model")).toMatch(/cs_CZ-jirka-medium\.onnx$/);
    expect(Number(arg("--length_scale"))).toBeCloseTo(1.2, 3); // lengthScale postavy
    expect(arg("--noise_scale")).toBe("0.667");
    // délka odpovídá tempu (19 znaků / 14 × 1.2)
    expect(info.durationSeconds).toBeCloseTo((19 / 14) * 1.2, 1);
  });

  it("emoce mění tempo a hlasitost; rychlejší postava mluví rychleji", async () => {
    expect(emotionShape("nadšení", "")).toEqual({ tempo: 0.92, gainDb: 1.5 });
    expect(emotionShape("smutek", "")).toEqual({ tempo: 1.08, gainDb: -1.5 });
    expect(emotionShape("", "šeptem").gainDb).toBeLessThan(-3);
    const { provider, calls } = await fakePiper();
    await provider.synthesize({ text: "Gól!", voice: { ...(voice as object), speed: 1.25 } as never, speakerId: "narrator", emotion: "nadšení", delivery: "" });
    const [call] = await calls();
    expect(Number(call!.args[call!.args.indexOf("--length_scale") + 1])).toBeCloseTo((1 / 1.25) * 0.92, 3);
  });

  it("chyba Piperu je srozumitelná TTSError", async () => {
    const { provider } = await fakePiper();
    await expect(provider.synthesize({ text: "CHYBA", voice, speakerId: "narrator", emotion: "", delivery: "" })).rejects.toThrow(/Piper skončil s kódem 3/);
    const missing = new PiperProvider({ ...(await fakePiper()).provider["opts"], command: [path.join(os.tmpdir(), "neexistuje-piper")] });
    await expect(missing.synthesize({ text: "Ahoj", voice, speakerId: "narrator", emotion: "", delivery: "" })).rejects.toThrow(/voices:install/);
  });

  it("s FFmpeg posune výšku hlasu postavy (rubberband) a zachová délku", async () => {
    const ff = await findFfmpeg();
    if (!ff) {
      if (process.env.REQUIRE_FFMPEG) throw new Error("FFmpeg chybí");
      return;
    }
    const { provider } = await fakePiper({ ffmpegPath: ff.path });
    const chain = await provider.filterChain(provider.tuningFor("brankar-ivan"), 0);
    expect(chain).toMatch(/rubberband=pitch=0\.79|asetrate/);
    const wav = await provider.synthesize({ text: "Tohle chytím.", voice, speakerId: "brankar-ivan", emotion: "", delivery: "" });
    const info = parseWav(wav);
    expect(info.sampleRate).toBe(24000);
    expect(info.durationSeconds).toBeCloseTo((13 / 14) * 1.2, 0);
    expect(rms(wav)).toBeGreaterThan(0.02);
  });

  it("studio s Piperem: díl má slyšitelné repliky a finální mix", async () => {
    const { provider } = await fakePiper();
    const { app, dir } = await createTestApp({ tts: provider });
    await app.closeRoundAndGenerate();
    const ep = await app.generateEpisodeAudio("ep-001");
    expect(ep.audio).toMatchObject({ provider: "piper", silent: false, sampleRate: 24000 });
    const first = ep.scenes[0]!.shots.flatMap((s) => s.dialogue)[0]!;
    expect(rms(await readFile(path.join(dir, "output", first.audioFilePath!)))).toBeGreaterThan(0.05);
    expect(ep.audio!.mixPath).toBeTruthy();
    expect(existsSync(path.join(dir, "output", ep.audio!.mixPath!))).toBe(true);
  }, 120_000);

  it("stav a instalace: zná platformy, stáhne program i hlas a přeskočí, co už je", async () => {
    expect(piperAsset("win32", "x64")).toBe("piper_windows_amd64.zip");
    expect(piperAsset("linux", "x64")).toBe("piper_linux_x86_64.tar.gz");
    expect(piperAsset("darwin", "arm64")).toBe("piper_macos_aarch64.tar.gz");
    const dir = await mkdtemp(path.join(os.tmpdir(), "piper-install-"));
    expect(piperStatus(dir, "cs_CZ-jirka-medium")).toMatchObject({ installed: false, executableFound: false, modelFound: false });

    const ran: string[] = [];
    const exe = process.platform === "win32" ? "piper.exe" : "piper";
    const run = async (cmd: string, args: string[], cwd: string) => {
      ran.push(`${cmd} ${args.at(-1)}`);
      if (cmd === "curl") await writeFile(args[args.indexOf("-o") + 1]!, "x");
      if (cmd === "tar") {
        await mkdir(path.join(cwd, "piper"), { recursive: true });
        await writeFile(path.join(cwd, "piper", exe), "#!/bin/sh\n");
      }
    };
    const status = await installPiper({ dir, models: ["cs_CZ-jirka-medium"], run });
    expect(status.installed).toBe(true);
    expect(ran.some((r) => r.includes("rhasspy/piper/releases/download/2023.11.14-2/"))).toBe(true);
    expect(ran.some((r) => r.endsWith("cs/cs_CZ/jirka/medium/cs_CZ-jirka-medium.onnx"))).toBe(true);
    expect(ran.some((r) => r.endsWith("cs_CZ-jirka-medium.onnx.json"))).toBe(true);

    ran.length = 0;
    await installPiper({ dir, models: ["cs_CZ-jirka-medium"], run });
    expect(ran).toEqual([]); // vše už je staženo
    await expect(installPiper({ dir, models: ["xx_XX-nikdo"], run })).rejects.toThrow(/Neznámý hlas/);
  });
});

describe("hudba a zvukové efekty (vlastní syntéza)", () => {
  it("smyčky hudby a efekty nejsou tiché a mají správnou délku", () => {
    for (const mood of ["theme", "bed", "tension"] as const) {
      const loop = musicLoop(mood, 24000, 112);
      // 8 taktů po 4 dobách při 112 BPM (napětí hraje pomaleji – 85 % tempa)
      expect(loop.length / 24000).toBeCloseTo((8 * 4 * 60) / (mood === "tension" ? 112 * 0.85 : 112), 1);
      expect(peak(loop.subarray(0, 24000 * 4))).toBeGreaterThan(0.1);
    }
    const whoosh = sfxSound("whoosh", 24000);
    expect(whoosh.length).toBeGreaterThan(2400);
    expect(peak(whoosh)).toBeGreaterThan(0.3);
  });

  it("popisy ze scénáře se mapují na zvuky a nálady", () => {
    expect(sfxForDescription("Přechod mezi scénami")).toBe("whoosh");
    expect(sfxForDescription("hvizd píšťalky")).toBe("whistle");
    expect(sfxForDescription("ruch hospody")).toBe("crowd");
    expect(sfxForDescription("ťukání do displeje")).toBe("click");
    expect(sfxForDescription("smích")).toBeNull();
    expect(moodForMusic("Úvodní znělka", "")).toBe("theme");
    expect(moodForMusic("napjatá hudba", "")).toBe("tension");
    expect(moodForMusic("klidný podkres", "")).toBe("bed");
  });

  it("finální mix dílu: hudba a efekty mají soubory, mix je slyšitelný a sedí na délku dílu", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    const ep = await app.generateEpisodeAudio("ep-001");
    const out = path.join(dir, "output");
    const manifest = AudioManifestSchema.parse(JSON.parse(await readFile(path.join(out, ep.audio!.manifestPath), "utf8")));
    expect(manifest.mixPath).toBe(ep.audio!.mixPath);
    const mix = await readFile(path.join(out, ep.audio!.mixPath!));
    expect(parseWav(mix).durationSeconds).toBeCloseTo(ep.audio!.totalDurationSeconds, 1);
    expect(rms(mix)).toBeGreaterThan(0.005); // i s tichým mockem hraje hudba
    expect(manifest.tracks.music.every((m) => m.audioFilePath)).toBe(true);
    expect(manifest.tracks.music.some((m) => m.id.startsWith("music-bed-"))).toBe(true);
    expect(manifest.tracks.sfx.some((s) => s.id.startsWith("sfx-transition-"))).toBe(true);
    expect(manifest.tracks.sfx.some((s) => s.id === "sfx-vote")).toBe(true);
    expect(manifest.tracks.sfx.filter((s) => s.audioFilePath).length / manifest.tracks.sfx.length).toBeGreaterThan(0.6);
  }, 120_000);
});
