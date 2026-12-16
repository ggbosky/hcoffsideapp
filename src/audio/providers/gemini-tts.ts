import type { VoiceProfile } from "../../domain";
import { TTSError, type TTSProvider, type TTSRequest } from "../tts-provider";
import { encodeWav, monoFormat } from "../wav";

export interface GeminiOptions {
  apiKey: string;
  /** Model s podporou řeči, např. gemini-2.5-flash-preview-tts. */
  modelId: string;
  /** Hlas vypravěče a postav bez vlastního hlasu (výchozí „Puck“). */
  defaultVoice: string;
  /** Hlas podle id postavy ('narrator' = vypravěč). */
  voices: Record<string, string>;
  /** Vzorkovací frekvence PCM, které Gemini vrací (24 000 Hz). */
  sampleRate: number;
  baseUrl?: string;
  timeoutSec?: number;
  maxRetries?: number;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com";

/** Emoce / pokyny k režii → krátká věta na začátku textu (Gemini TTS řídí projev přirozeným jazykem). */
export function styleDirection(emotion: string, delivery: string): string {
  const parts = [emotion, delivery]
    .map((s) => s.trim())
    .filter((s) => s && s.toLowerCase() !== "vypravěč" && s.toLowerCase() !== "neutrální");
  return parts.length ? `Řekni česky, ${parts.join(", ")}: ` : "Řekni česky: ";
}

/**
 * Google Gemini Text-to-Speech (hlas „Puck“ a další): POST …/models/{model}:generateContent
 * s `responseModalities: ["AUDIO"]`. Odpověď je surové 16bit PCM 24 kHz (base64), které se zabalí do WAV.
 * Opakuje pokus při 429 / 5xx / výpadku sítě.
 */
export class GeminiProvider implements TTSProvider {
  readonly name = "gemini";
  readonly silent = false;
  readonly cacheKey: string;
  private readonly baseUrl: string;

  constructor(
    private readonly opts: GeminiOptions,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    if (!opts.apiKey.trim()) throw new TTSError("Chybí GEMINI_API_KEY.");
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.cacheKey = `gemini|${opts.modelId}|${opts.defaultVoice}|${JSON.stringify(opts.voices)}`;
  }

  checkVoice(): string | null {
    return null;
  }

  voiceFor(speakerId: string): string {
    return this.opts.voices[speakerId] ?? this.opts.defaultVoice;
  }

  async synthesize(req: TTSRequest): Promise<Buffer> {
    const text = req.text.replace(/\s+/g, " ").trim();
    if (!text) throw new TTSError(`Prázdná replika (${req.speakerId}).`);
    const url = `${this.baseUrl}/v1beta/models/${encodeURIComponent(this.opts.modelId)}:generateContent`;
    const body = {
      contents: [{ parts: [{ text: `${styleDirection(req.emotion, req.delivery)}${text}` }] }],
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: this.voiceFor(req.speakerId) } } },
      },
    };
    const maxRetries = this.opts.maxRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request(url, body, req.speakerId);
      } catch (err) {
        const retryable = err instanceof TTSError ? err.retryable : true;
        if (!retryable || attempt >= maxRetries) throw err instanceof TTSError ? err : new TTSError(`Gemini: ${(err as Error).message}`, false, err);
        await this.sleep(2 ** attempt * 1000);
      }
    }
  }

  private async request(url: string, body: unknown, speakerId: string): Promise<Buffer> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "x-goog-api-key": this.opts.apiKey, "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout((this.opts.timeoutSec ?? 90) * 1000),
      });
    } catch (err) {
      throw new TTSError(`Gemini: síťová chyba (${(err as Error).message})`, true, err);
    }
    if (!res.ok) {
      const detail = await readErrorDetail(res);
      if (res.status === 429 || res.status >= 500) throw new TTSError(`Gemini ${res.status}: ${detail}`, true);
      if (res.status === 400 && /API key/i.test(detail)) throw new TTSError(`Gemini odmítl API klíč: ${detail}`);
      if (res.status === 401 || res.status === 403) throw new TTSError(`Gemini odmítl API klíč (${res.status}): ${detail}`);
      throw new TTSError(`Gemini ${res.status} pro „${speakerId}“: ${detail}`);
    }
    const json = (await res.json().catch(() => null)) as { candidates?: { content?: { parts?: { inlineData?: { data?: string } }[] } }[] } | null;
    const data = json?.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
    if (!data) throw new TTSError(`Gemini nevrátil audio pro „${speakerId}“ (model občas vrátí jen text, zkusí se znovu).`, true);
    const pcm = Buffer.from(data, "base64");
    if (pcm.length < 2) throw new TTSError(`Gemini vrátil prázdné audio pro „${speakerId}“.`, true);
    return encodeWav(pcm, monoFormat(this.opts.sampleRate));
  }
}

async function readErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { error?: { message?: string } };
    if (json.error?.message) return json.error.message;
  } catch {
    // není JSON
  }
  return text.slice(0, 300) || res.statusText;
}

export type { VoiceProfile };
