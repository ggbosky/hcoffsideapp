import { describe, expect, it } from "vitest";
import { GeminiProvider, parseWav, styleDirection, TTSError } from "../src/audio";

const voice = { voiceId: null, speed: 1 } as never;
const opts = { apiKey: "k", modelId: "m", defaultVoice: "Puck", voices: { "brankar-ivan": "Charon" }, sampleRate: 24000, maxRetries: 2 };

function pcm(samples = 2400): string {
  return Buffer.alloc(samples * 2, 1).toString("base64");
}
const ok = (data: string) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;rate=24000", data } }] } }] }), { status: 200 });

describe("Gemini TTS (hlas Puck)", () => {
  it("pošle hlas postavy a pokyn k projevu, PCM zabalí do WAV 24 kHz", async () => {
    const calls: { url: string; headers: Record<string, string>; body: any }[] = [];
    const p = new GeminiProvider(opts, async (url, init) => {
      calls.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return ok(pcm());
    });
    const wav = await p.synthesize({ text: "Ahoj, jsem  vypravěč.", voice, speakerId: "narrator", emotion: "vypravěč", delivery: "" });
    const parsed = parseWav(wav);
    expect(parsed.sampleRate).toBe(24000);
    expect(parsed.frames).toBe(2400);
    expect(parsed.durationSeconds).toBeCloseTo(0.1, 3);
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/models/m:generateContent");
    expect(calls[0]!.headers["x-goog-api-key"]).toBe("k");
    expect(calls[0]!.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Puck");
    expect(calls[0]!.body.contents[0].parts[0].text).toBe("Řekni česky: Ahoj, jsem vypravěč.");

    await p.synthesize({ text: "Zeď.", voice, speakerId: "brankar-ivan", emotion: "klidně", delivery: "pomalu" });
    expect(calls[1]!.body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe("Charon");
    expect(calls[1]!.body.contents[0].parts[0].text).toMatch(/^Řekni česky, klidně, pomalu: Zeď\.$/);
  });

  it("opakuje při 429 a při odpovědi bez audia, špatný klíč nezkouší znovu", async () => {
    let n = 0;
    const slept: number[] = [];
    const p = new GeminiProvider(opts, async () => {
      n++;
      if (n === 1) return new Response(JSON.stringify({ error: { message: "Quota exceeded. Please retry in 30.5s." } }), { status: 429 });
      if (n === 2) return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "jen text" }] } }] }), { status: 200 });
      return ok(pcm());
    }, async (ms) => void slept.push(ms));
    await p.synthesize({ text: "Test.", voice, speakerId: "narrator", emotion: "", delivery: "" });
    expect(n).toBe(3);
    expect(slept).toEqual([31500, 1000]); // 429: Google řekl 30,5 s; bez audia: 1 s

    let m = 0;
    const bad = new GeminiProvider(opts, async () => {
      m++;
      return new Response(JSON.stringify({ error: { message: "API key not valid" } }), { status: 400 });
    }, async () => {});
    await expect(bad.synthesize({ text: "Test.", voice, speakerId: "narrator", emotion: "", delivery: "" })).rejects.toThrow(/klíč/);
    expect(m).toBe(1);
  });

  it("limit za minutu: počká a zopakuje; denní limit selže hned s jasnou hláškou; requestsPerMinute rozestoupí požadavky", async () => {
    const day = new GeminiProvider(opts, async () => new Response(JSON.stringify({ error: { message: "Quota exceeded for metric generate_content_free_tier_requests PerDay" } }), { status: 429 }), async () => {});
    await expect(day.synthesize({ text: "Test.", voice, speakerId: "narrator", emotion: "", delivery: "" })).rejects.toThrow(/DENNÍ limit/);

    const slept: number[] = [];
    let calls = 0;
    const p = new GeminiProvider({ ...opts, requestsPerMinute: 3 }, async () => (calls++, ok(pcm())), async (ms) => void slept.push(ms));
    await Promise.all([1, 2, 3].map(() => p.synthesize({ text: "Test.", voice, speakerId: "narrator", emotion: "", delivery: "" })));
    expect(calls).toBe(3);
    expect(slept.length).toBe(2); // první hned, další po 20 s a 40 s
    expect(slept[1]! - slept[0]!).toBeGreaterThan(15_000);
  });

  it("bez klíče selže, styleDirection ignoruje „vypravěč“", () => {
    expect(() => new GeminiProvider({ ...opts, apiKey: " " })).toThrow(TTSError);
    expect(styleDirection("vypravěč", "")).toBe("Řekni česky: ");
  });
});
