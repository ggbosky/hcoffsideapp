import { findFfmpeg } from "../../renderer/ffmpeg";
import { keyGreenScreen } from "../chroma";
import type { ImageClient } from "./external-image";

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface GeminiImageOptions {
  apiKey: string;
  /** Např. gemini-2.5-flash-image. */
  model: string;
  timeoutSec?: number;
  /** FFmpeg na odklíčování zeleného pozadí postav (Gemini neumí průhlednost); null = najít automaticky. */
  ffmpegPath: string | null;
  baseUrl?: string;
}

const GREEN = "Postava stojí na úplně jednolitém, rovnoměrně jasně zeleném pozadí (#00FF00, chroma key), bez stínu na zemi, bez podlahy, bez dalších předmětů v pozadí. Na postavě nesmí být nic zeleného.";

/**
 * Google Gemini – generování a úprava obrázků (bez SDK):
 *   POST /v1beta/models/{model}:generateContent  (x-goog-api-key)
 *   parts: text (+ inline_data s referenčním obrázkem při úpravě) → odpověď: parts[].inlineData.data (base64)
 * Průhlednost: postava se kreslí na zelené pozadí a odklíčuje se FFmpegem (keyGreenScreen).
 */
export class GeminiImageClient implements ImageClient {
  readonly name = "gemini";
  private readonly baseUrl: string;

  constructor(
    private readonly opts: GeminiImageOptions,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    if (!opts.apiKey.trim()) throw new Error("Chybí GEMINI_API_KEY.");
    this.baseUrl = (opts.baseUrl ?? "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
  }

  async generate(req: { prompt: string; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer> {
    const img = await this.call(req.transparent ? `${req.prompt} ${GREEN}` : req.prompt, null, req.size);
    return req.transparent ? this.key(img) : img;
  }

  async edit(req: { prompt: string; image: Buffer; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer> {
    const img = await this.call(req.transparent ? `${req.prompt} ${GREEN}` : req.prompt, req.image, req.size);
    return req.transparent ? this.key(img) : img;
  }

  private async key(img: Buffer): Promise<Buffer> {
    const bin = await findFfmpeg(this.opts.ffmpegPath);
    if (!bin) throw new Error("Na průhledné postavy z Gemini je potřeba FFmpeg (npm install stáhne ffmpeg-static).");
    return keyGreenScreen(bin.path, img);
  }

  private async call(prompt: string, reference: Buffer | null, size: "landscape" | "portrait"): Promise<Buffer> {
    const parts: unknown[] = [{ text: prompt }];
    if (reference) parts.push({ inline_data: { mime_type: "image/png", data: reference.toString("base64") } });
    const res = await this.fetchImpl(`${this.baseUrl}/v1beta/models/${encodeURIComponent(this.opts.model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": this.opts.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: size === "landscape" ? "16:9" : "2:3" } },
      }),
      signal: AbortSignal.timeout((this.opts.timeoutSec ?? 180) * 1000),
    });
    const text = await res.text();
    type Part = { inlineData?: { data?: string }; inline_data?: { data?: string }; text?: string };
    let json: { candidates?: { content?: { parts?: Part[] }; finishReason?: string }[]; error?: { message?: string; status?: string }; promptFeedback?: { blockReason?: string } } = {};
    try {
      json = JSON.parse(text);
    } catch {
      // není JSON
    }
    if (!res.ok) {
      const detail = json.error?.message ?? text.slice(0, 300);
      if (res.status === 429) throw new Error(`Gemini: vyčerpaný limit (429) – zkus to později nebo zapni placený tarif. ${detail}`);
      if (res.status === 400 || res.status === 403) throw new Error(`Gemini odmítl požadavek (${res.status}): ${detail}`);
      throw new Error(`Gemini ${res.status}: ${detail}`);
    }
    const all = json.candidates?.[0]?.content?.parts ?? [];
    const data = all.map((p) => p.inlineData?.data ?? p.inline_data?.data).find(Boolean);
    if (!data) {
      const why = json.promptFeedback?.blockReason ?? json.candidates?.[0]?.finishReason ?? all.map((p) => p.text).filter(Boolean).join(" ").slice(0, 200);
      throw new Error(`Gemini nevrátil obrázek${why ? ` (${why})` : ""}.`);
    }
    return Buffer.from(data, "base64");
  }
}
