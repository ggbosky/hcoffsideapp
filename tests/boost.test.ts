import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findMusicFiles } from "../src/audio/music-library";
import { narrationTexts } from "../src/audio/studio";
import { promoCardRows, promoLines, PromoConfigSchema } from "../src/promo";
import { findFfmpeg } from "../src/renderer/ffmpeg";
import { GeminiImageClient } from "../src/visual/providers/gemini-image";
import { imageSize, svgToPng } from "../src/visual/raster";
import { stingerSvg } from "../src/visual/svg";
import { mouthSpans, voiceEnvelope, wordTimes } from "../src/visual/voice";
import { createTestApp } from "./helpers";

const ffmpeg = await findFfmpeg(null);

/** Obálka „řeči“: slabiky po 200 ms (100 ms hlas, 100 ms ticho) mezi 1 a 3 s. */
const syllables = () => voiceEnvelope(Array.from({ length: 400 }, (_, i) => (i >= 100 && i < 300 ? (Math.floor(i / 10) % 2 === 0 ? -18 : -45) : -90)));

describe("krok 15: lip-sync a karaoke titulky", () => {
  it("pusa se během řeči otevírá a zavírá, v tichu je zavřená; hranice sedí na snímky", () => {
    const spans = mouthSpans(syllables(), 0.5, 3.5, 25);
    expect(spans[0]!.start).toBe(0.5);
    expect(spans.at(-1)!.end).toBe(3.5);
    const opens = spans.filter((s) => s.open);
    expect(opens.length).toBeGreaterThanOrEqual(6);
    // v tichu (0,5–1 s a 3–3,5 s) zavřená
    for (const s of opens) expect(s.start).toBeGreaterThanOrEqual(0.95);
    for (const s of spans.slice(0, -1)) expect(Math.abs(s.end * 25 - Math.round(s.end * 25))).toBeLessThan(1e-6);
    // žádné blikání: každá poloha drží aspoň 2 snímky (kromě krajů)
    for (const s of spans.slice(1, -1)) expect(Math.round((s.end - s.start) * 25)).toBeGreaterThanOrEqual(2);
  });

  it("bez zvuku (nebo s tichou stopou) se pusa pravidelně hýbe", () => {
    for (const env of [null, voiceEnvelope(new Array(300).fill(-100))]) {
      const spans = mouthSpans(env, 0, 2, 25);
      expect(spans.filter((s) => s.open).length).toBeGreaterThan(4);
    }
  });

  it("časy slov: navazují, pokrývají titulek a začínají až s hlasem", () => {
    const words = "Chybí nám třicet puků, co teď?!".split(" ");
    const ws = wordTimes(words, 0.6, 3.4, syllables());
    expect(ws.map((w) => w.text)).toEqual(words);
    expect(ws[1]!.start).toBeGreaterThan(0.95);
    expect(ws.at(-1)!.end).toBe(3.4);
    ws.slice(1).forEach((w, i) => expect(w.start).toBeCloseTo(ws[i]!.end, 6));
    // delší slovo trvá déle
    const d = (i: number) => ws[i]!.end - ws[i]!.start;
    expect(d(2)).toBeGreaterThan(d(1));
  });

  it("stinger zakryje v půlce přechodu celý obraz", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">${stingerSvg(320, 180, 0.5)}</svg>`;
    expect(svg).toContain("HC OFFSIDE");
    const png = await svgToPng(svg);
    expect(imageSize(png)).toMatchObject({ width: 320, height: 180 });
  });
});

describe("krok 15: promo obchodu a sítí", () => {
  const promo = PromoConfigSchema.parse({
    store: { name: "Offside Store", url: "https://example.org/store/", pitch: "dresy a puky" },
    socials: [
      { platform: "TikTok", short: "TT", handle: "@hc", url: "https://tiktok.example/@hc" },
      { platform: "Instagram", short: "IG" },
    ],
    spoken: "Merch najdete v Offside Store.",
  });

  it("popisky: plné odkazy u dlouhých, stručně u krátkých; prázdná síť se nezobrazí", () => {
    expect(promoLines(promo, "long")).toEqual(["🛒 OFFSIDE STORE – dresy a puky: https://example.org/store/", "TikTok: https://tiktok.example/@hc"]);
    expect(promoLines(promo, "short")).toEqual(["🛒 Merch HC Offside: example.org/store"]);
    expect(promoCardRows(promo).map((r) => r.label)).toEqual(["★  example.org/store", "TT  @hc"]);
    expect(promoLines(null, "long")).toEqual([]);
  });

  it("vypravěč řekne promo větu jen v hlavním dílu", () => {
    const ep = { episodeNumber: 3, title: "T", logline: "L", nextVote: { question: "Co dál?", options: [{ label: "A" }, { label: "B" }] }, format: "full_episode", recap: [] } as never;
    const cfg = { narration: { intro: false, outro: true, introTemplate: "", outroTemplate: "{question}", promoSentence: promo.spoken } };
    expect(narrationTexts(ep, { series: { title: "HC" } } as never, cfg).outro).toBe("Co dál? Merch najdete v Offside Store.");
    expect(narrationTexts({ ...(ep as object), format: "daily_short" } as never, { series: { title: "HC" } } as never, cfg).outro).toBe("Co dál?");
  });

  it("výchozí config/promo.json: odkaz na obchod v popisu YouTube, v popiscích i v kartě na konci videa", async () => {
    const t = await createTestApp();
    expect(t.app.config.promo?.store.url).toMatch(/^https:\/\//);
    expect(t.app.config.publish.settings.metadata.promoLines.join("\n")).toContain(t.app.config.promo!.store.url);
    expect(t.app.config.distribution.promo.long[0]).toContain("OFFSIDE STORE");
    expect(t.app.config.visual.promo?.rows[0]?.label).toContain("★");
    expect(t.app.config.audio.narration.promoSentence).toBeTruthy();
  });
});

describe("krok 15: vlastní hudba", () => {
  it("soubory se roztřídí podle začátku názvu (theme/znelka, bed/podkres, tension/napeti)", async () => {
    const dir = path.join(os.tmpdir(), `hc-music-test-${process.pid}`);
    await mkdir(dir, { recursive: true });
    for (const f of ["znelka-hc.mp3", "Podkres 1.wav", "napeti.ogg", "theme2.mp3", "readme.txt", "jine.mp3"]) await writeFile(path.join(dir, f), "x");
    const found = await findMusicFiles(dir);
    expect(found.theme.map((f) => path.basename(f))).toEqual(["theme2.mp3", "znelka-hc.mp3"]);
    expect(found.bed.map((f) => path.basename(f))).toEqual(["Podkres 1.wav"]);
    expect(found.tension.map((f) => path.basename(f))).toEqual(["napeti.ogg"]);
  });
});

describe("krok 15: AI obrázky přes Gemini", () => {
  it.skipIf(!ffmpeg)("postava na zeleném pozadí → průhledné PNG oříznuté na postavu; reference se posílá při úpravě", async () => {
    const green = await svgToPng(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600"><rect width="400" height="600" fill="#00ff00"/><rect x="150" y="100" width="100" height="400" rx="30" fill="#c0392b" stroke="#111" stroke-width="8"/></svg>`);
    const calls: { url: string; body: { contents: { parts: { text?: string; inline_data?: unknown }[] }[]; generationConfig: { imageConfig: { aspectRatio: string } } }; key: string }[] = [];
    const fake = async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)["x-goog-api-key"]! });
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: green.toString("base64") } }] } }] }), { status: 200 });
    };
    const client = new GeminiImageClient({ apiKey: "test-key", model: "gemini-2.5-flash-image", ffmpegPath: null }, fake);
    const png = await client.generate({ prompt: "Hokejista", size: "portrait", transparent: true });
    const { width, height } = imageSize(png);
    // obrys postavy 108×408 + 2 % okraj
    expect(width).toBeGreaterThan(100);
    expect(width).toBeLessThan(140);
    expect(height).toBeGreaterThan(400);
    expect(height).toBeLessThan(440);
    expect(calls[0]!.url).toContain("gemini-2.5-flash-image:generateContent");
    expect(calls[0]!.key).toBe("test-key");
    expect(calls[0]!.body.generationConfig.imageConfig.aspectRatio).toBe("2:3");
    expect(calls[0]!.body.contents[0]!.parts[0]!.text).toContain("#00FF00");

    await client.edit({ prompt: "Stejná postava, usmívá se", image: png, size: "portrait", transparent: true });
    expect(calls[1]!.body.contents[0]!.parts[1]!.inline_data).toBeTruthy();

    const bg = await client.generate({ prompt: "Zimák", size: "landscape", transparent: false });
    expect(bg.equals(green)).toBe(true);
    expect(calls[2]!.body.generationConfig.imageConfig.aspectRatio).toBe("16:9");
  });

  it("chyby Gemini mají srozumitelnou zprávu", async () => {
    const client = new GeminiImageClient({ apiKey: "k", model: "m", ffmpegPath: null }, async () => new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 }));
    await expect(client.generate({ prompt: "x", size: "landscape", transparent: false })).rejects.toThrow(/limit \(429\)/);
    const empty = new GeminiImageClient({ apiKey: "k", model: "m", ffmpegPath: null }, async () => new Response(JSON.stringify({ candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] }), { status: 200 }));
    await expect(empty.generate({ prompt: "x", size: "landscape", transparent: false })).rejects.toThrow(/SAFETY/);
  });

  it("stav balíčku: spočítá chybějící obrázky a bez generátoru poradí, co nastavit", async () => {
    const t = await createTestApp();
    const s = await t.app.assetPackStatus();
    const chars = (await t.app.getCharacters()).length;
    const locations = s.items.filter((i) => i.kind === "background").length;
    expect(locations).toBeGreaterThan(2);
    expect(s.total).toBe(locations + chars * 9);
    expect(s.missing).toBe(s.total);
    expect(s.generator).toBeNull();
    expect(s.howTo).toContain("IMAGE_PROVIDER=gemini");
    await expect(t.app.generateAssetPack()).rejects.toThrow(/IMAGE_PROVIDER=gemini/);
  });
});
