import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { alignRecording, encodeWav, estimateVoiceover, lineKey, monoFormat, padTimelineToMinimum, parseWav, speechUnits } from "../src/audio";
import type { Shot } from "../src/domain";
import { crc32, createZip } from "../src/audio/zip";
import { findFfmpeg } from "../src/renderer/ffmpeg";
import { createTestApp } from "./helpers";

const ffmpeg = await findFfmpeg(null);
if (!ffmpeg && process.env.REQUIRE_FFMPEG === "1") throw new Error("REQUIRE_FFMPEG=1, ale FFmpeg nebyl nalezen.");

const SR = 24000;

/** Deterministický generátor: „řeč“ = tón s hlasivkovou obálkou, „ticho“ = slabý šum. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

function synthRecording(
  units: { text: string }[],
  opts: {
    pauseSec: (i: number) => number;
    secPerChar?: number;
    seed?: number;
    noise?: number;
  },
) {
  const rand = rng(opts.seed ?? 7);
  const noise = opts.noise ?? 0.002;
  const chunks: Int16Array[] = [];
  const truth: { start: number; end: number }[] = [];
  let t = 0;
  const silence = (sec: number) => {
    const n = Math.round(sec * SR);
    const a = new Int16Array(n);
    for (let i = 0; i < n; i++) a[i] = Math.round((rand() - 0.5) * 2 * noise * 32767);
    chunks.push(a);
    t += n;
  };
  silence(0.7);
  units.forEach((u, idx) => {
    const sec = (u.text.length + 6) * (opts.secPerChar ?? 0.06) * (0.85 + rand() * 0.3);
    const n = Math.round(sec * SR);
    const a = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const syll = 0.55 + 0.45 * Math.sin((2 * Math.PI * 4.5 * i) / SR); // slabiky ~4,5 Hz, nikdy úplně ticho
      a[i] = Math.round(Math.sin((2 * Math.PI * 180 * i) / SR) * 0.35 * syll * 32767 + (rand() - 0.5) * noise * 32767);
    }
    truth.push({ start: t / SR, end: (t + n) / SR });
    chunks.push(a);
    t += n;
    if (idx < units.length - 1) silence(opts.pauseSec(idx));
  });
  silence(1.2);
  const all = new Int16Array(t);
  let o = 0;
  for (const c of chunks) {
    all.set(c, o);
    o += c.length;
  }
  return { samples: all, truth };
}

const lines = Array.from({ length: 24 }, (_, i) => ({
  key: `u${i}`,
  text: "Ahoj trenére, dneska to bude ještě náročné ".repeat(1 + (i % 4)).trim(),
}));

describe("rozstřihání nahrávky podle scénáře (alignRecording)", () => {
  it("najde hranice v pauzách a klipy odpovídají skutečným větám", () => {
    const { samples, truth } = synthRecording(lines, {
      pauseSec: (i) => (i % 6 === 5 ? 3.5 : 1.2),
    });
    const { units, report } = alignRecording(samples, SR, lines);
    expect(units).toHaveLength(lines.length);
    expect(report.forcedCuts).toBe(0);
    expect(report.pausesFound).toBe(lines.length - 1);
    units.forEach((u, i) => {
      // klip obsahuje celou větu (s malou rezervou) a nic z té sousední
      expect(u.startSec).toBeLessThanOrEqual(truth[i]!.start + 0.01);
      expect(u.endSec).toBeGreaterThanOrEqual(truth[i]!.end - 0.01);
      if (i > 0) expect(u.startSec).toBeGreaterThanOrEqual(truth[i - 1]!.end - 0.01);
      if (i < lines.length - 1) expect(u.endSec).toBeLessThanOrEqual(truth[i + 1]!.start + 0.01);
      expect(u.durationSec).toBeLessThan(truth[i]!.end - truth[i]!.start + 0.3);
    });
    expect(report.warnings).toEqual([]);
  });

  it("vydrží, když čtenář zrychlí a zpomalí (různé tempo a hlučné pozadí)", () => {
    const { samples, truth } = synthRecording(lines, {
      pauseSec: () => 0.9,
      secPerChar: 0.045,
      seed: 99,
      noise: 0.01,
    });
    const { units, report } = alignRecording(samples, SR, lines);
    expect(report.forcedCuts).toBe(0);
    units.forEach((u, i) => {
      expect(Math.abs((u.startSec + u.endSec) / 2 - (truth[i]!.start + truth[i]!.end) / 2)).toBeLessThan(0.2);
    });
  });

  it("bez pauz vynutí řezy podle délky textu a upozorní na to", () => {
    const { samples } = synthRecording(lines, { pauseSec: () => 0.12 });
    const { units, report } = alignRecording(samples, SR, lines);
    expect(units).toHaveLength(lines.length);
    expect(report.forcedCuts).toBeGreaterThan(5);
    expect(report.warnings.join(" ")).toMatch(/pauz/);
    // klipy nejsou prázdné a dohromady pokrývají řeč
    expect(units.every((u) => u.durationSec > 0.1)).toBe(true);
  });

  it("odmítne tichou nahrávku", () => {
    expect(() => alignRecording(new Int16Array(SR * 5), SR, lines)).toThrow(/tich/);
  });
});

describe("alignRecording – těžší případy", () => {
  const WORDS = ["trenér", "puk", "zápas", "brankář", "led", "pokladník", "dneska", "kabina", "hospoda", "kapitánka", "střela", "penalta"];
  for (const seed of [1, 4, 8])
    it(`realistická nahrávka: dechy uprostřed vět, různé tempo (seed ${seed})`, () => {
      const r = rng(seed);
      const N = 60;
      const units = Array.from({ length: N }, (_, i) => ({
        key: `u${i}`,
        text: Array.from({ length: 2 + Math.floor(r() * 16) }, () => WORDS[Math.floor(r() * WORDS.length)]).join(" ") + ".",
      }));
      const chunks: Int16Array[] = [];
      const truth: [number, number][] = [];
      let t = 0;
      const push = (a: Int16Array) => {
        chunks.push(a);
        t += a.length;
      };
      const sil = (sec: number) => {
        const n = Math.round(sec * SR);
        const a = new Int16Array(n);
        for (let i = 0; i < n; i++) a[i] = Math.round((r() - 0.5) * 0.02 * 32767);
        push(a);
      };
      const sp = (sec: number) => {
        const n = Math.round(sec * SR);
        const a = new Int16Array(n);
        for (let i = 0; i < n; i++)
          a[i] = Math.round(Math.sin((2 * Math.PI * 170 * i) / SR) * 0.3 * (0.5 + 0.5 * Math.sin((2 * Math.PI * 4 * i) / SR)) * 32767 + (r() - 0.5) * 0.02 * 32767);
        push(a);
      };
      sil(0.8);
      units.forEach((u, i) => {
        const pace = 0.05 * (0.7 + r() * 0.6);
        const total = (u.text.length + 4) * pace;
        const start = t / SR;
        if (u.text.length > 60) {
          sp(total * 0.5);
          sil(0.5 + r() * 0.3);
          sp(total * 0.5);
        } else sp(total);
        truth.push([start, t / SR]);
        if (i < N - 1) sil(0.9 + r() * 1.0);
      });
      sil(1);
      const all = new Int16Array(t);
      let o = 0;
      for (const c of chunks) {
        all.set(c, o);
        o += c.length;
      }
      const { units: out, report } = alignRecording(all, SR, units);
      let bad = 0;
      out.forEach((u, i) => {
        if (Math.abs((u.startSec + u.endSec) / 2 - (truth[i]![0] + truth[i]![1]) / 2) > 0.3) bad++;
      });
      expect(bad).toBe(0);
      expect(report.forcedCuts).toBe(0);
    });
});

describe("ZIP a Word scénář", () => {
  it("ZIP má správné CRC a jde přečíst zpět", () => {
    const zip = createZip([
      { name: "a.txt", data: "ahoj světe" },
      { name: "b/c.xml", data: "<x/>" },
    ]);
    // projdi lokální hlavičky
    let off = 0;
    const found: Record<string, string> = {};
    while (zip.readUInt32LE(off) === 0x04034b50) {
      const method = zip.readUInt16LE(off + 8);
      const crc = zip.readUInt32LE(off + 14);
      const size = zip.readUInt32LE(off + 18);
      const nameLen = zip.readUInt16LE(off + 26);
      const name = zip.toString("utf8", off + 30, off + 30 + nameLen);
      const data = zip.subarray(off + 30 + nameLen, off + 30 + nameLen + size);
      expect(method).toBe(0);
      expect(crc32(data)).toBe(crc);
      found[name] = (method === 0 ? data : inflateRawSync(data)).toString("utf8");
      off += 30 + nameLen + size;
    }
    expect(found).toEqual({ "a.txt": "ahoj světe", "b/c.xml": "<x/>" });
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  });

  it("Word scénář obsahuje všechny repliky v pořadí, bez zbytečných značek", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const { fileName, data } = await app.voiceoverDocx("ep-001");
    expect(fileName).toMatch(/^dil-01-.*-k-namluveni\.docx$/);
    expect(data.subarray(0, 2).toString()).toBe("PK");
    const doc = readEntry(data, "word/document.xml");
    const { episode, characters, world } = await prep(app);
    const units = speechUnits({
      episode,
      characters,
      world,
      config: app.config.audio,
    });
    let at = 0;
    for (const u of units) {
      const i = doc.indexOf(escapeXml(u.text), at);
      expect(i, `chybí text: ${u.text.slice(0, 40)}`).toBeGreaterThanOrEqual(at);
      at = i;
    }
    expect(doc).toContain("SCÉNA 1");
    expect(doc).toMatch(/Jak nahrávat/);
    const est = estimateVoiceover(units, episode, app.config.audio.timeline, 480);
    expect(est.recordingSec).toBeGreaterThan(est.speechSec);
  });
});

const shot = (shotNumber: number, lines: number, durationSec: number): Shot => ({
  shotNumber,
  shotType: "medium",
  durationSec,
  characters: [],
  action: "",
  emotions: [],
  dialogue: Array.from({ length: lines }, () => ({ characterId: "trener-bohous", text: "x", emotion: "", delivery: "" })),
  soundNotes: "",
  visualNotes: "",
});

async function prep(app: Awaited<ReturnType<typeof createTestApp>>["app"]) {
  const [episode, characters, world] = [await app.getEpisode("ep-001"), await app.getCharacters(), await app.ctx.repo.getWorld()];
  return { episode, characters, world };
}
const escapeXml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
function readEntry(zip: Buffer, name: string): string {
  let off = 0;
  while (zip.readUInt32LE(off) === 0x04034b50) {
    const size = zip.readUInt32LE(off + 18);
    const nameLen = zip.readUInt16LE(off + 26);
    const n = zip.toString("utf8", off + 30, off + 30 + nameLen);
    if (n === name) return zip.toString("utf8", off + 30 + nameLen, off + 30 + nameLen + size);
    off += 30 + nameLen + size;
  }
  throw new Error(`v ZIPu chybí ${name}`);
}

describe.skipIf(!ffmpeg)("vlastní namluvení: nahrávka → audio dílu (end-to-end)", () => {
  it("rozstřihne nahrávku, postaví audio z klipů a časová osa sedí", async () => {
    const { app, dir } = await createTestApp();
    await app.closeRoundAndGenerate();
    const { episode, characters, world } = await prep(app);
    const units = speechUnits({
      episode,
      characters,
      world,
      config: app.config.audio,
    });
    const { samples, truth } = synthRecording(units, {
      pauseSec: (i) => (units[i]!.sceneNumber !== units[i + 1]?.sceneNumber ? 3.5 : 1.3),
      secPerChar: 0.055,
    });
    const wav = encodeWav(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength), monoFormat(SR));

    const status0 = await app.recordingStatus("ep-001");
    expect(status0.exists).toBe(false);
    const res = await app.uploadRecording("ep-001", wav, "moje-nahravka.wav");
    expect(res.report.forcedCuts).toBe(0);
    expect(res.report.units).toBe(units.length);

    const ep = await app.getEpisode("ep-001");
    expect(ep.audio?.provider).toBe("recorded");
    expect(ep.audio?.silent).toBe(false);
    // každá replika dostala klip a jeho délka sedí na skutečnou větu (do 0,25 s)
    const lineUnits = units.filter((u) => u.kind === "line");
    const durations = ep.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.dialogue.map((l) => l.durationSeconds!)));
    expect(durations).toHaveLength(lineUnits.length);
    lineUnits.forEach((u, i) => {
      const idx = units.indexOf(u);
      const real = truth[idx]!.end - truth[idx]!.start;
      expect(Math.abs(durations[i]! - real)).toBeLessThan(0.25);
    });
    expect(ep.video).toBeNull();
    const total = ep.audio!.totalDurationSeconds;
    expect(total).toBeGreaterThan(res.report.speechSec);

    const st = await app.recordingStatus("ep-001");
    expect(st).toMatchObject({ exists: true, stale: null });
    expect(st.meta?.filename).toBe("moje-nahravka.wav");

    // přeřazení s jinou minimální pauzou jde bez nového nahrávání
    const again = await app.realignRecording("ep-001", { minPauseSec: 0.8 });
    expect(again.report.units).toBe(units.length);
    // klipy jsou na disku
    const clip = parseWav(await (await import("node:fs/promises")).readFile(`${dir}/output/episodes/ep-001/recording/clips/${units[0]!.key}.wav`));
    expect(clip.sampleRate).toBe(SR);
  });

  it("kratší nahrávka: pauzy se prodlouží, aby měl díl aspoň 8 minut", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const { episode, characters, world } = await prep(app);
    const units = speechUnits({ episode, characters, world, config: app.config.audio });
    const { samples } = synthRecording(units, { pauseSec: (i) => (units[i]!.sceneNumber !== units[i + 1]?.sceneNumber ? 3.3 : 1.2), secPerChar: 0.04 });
    const wav = encodeWav(Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength), monoFormat(SR));
    const res = await app.uploadRecording("ep-001", wav, "kratka.wav");
    expect(res.timeline.padded).toBe(true);
    expect(res.timeline.pauseBetweenLinesSec).toBeGreaterThan(app.config.audio.timeline.pauseBetweenLinesSec);
    const ep = await app.getEpisode("ep-001");
    if (res.timeline.shortBySec === 0) expect(ep.audio!.totalDurationSeconds).toBeGreaterThanOrEqual(480);
    else expect(ep.audio!.totalDurationSeconds).toBeGreaterThanOrEqual(480 - res.timeline.shortBySec - 1);
  });

  it("špatný soubor skončí srozumitelnou chybou, ne pádem", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    await expect(app.uploadRecording("ep-001", Buffer.alloc(5000, 1), "nesmysl.mp3")).rejects.toThrow(/zvuk|čtení|přečíst/i);
  });
});
