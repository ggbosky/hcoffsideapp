import type { VoiceProfile } from "../../domain";
import { TTSError, type TTSProvider, type TTSRequest } from "../tts-provider";
import { encodeWav, monoFormat, parseWav } from "../wav";

export interface ElevenLabsOptions {
  apiKey: string;
  /** Např. eleven_multilingual_v2 (umí češtinu), eleven_flash_v2_5, eleven_v3. */
  modelId: string;
  /** wav_<Hz> nebo pcm_<Hz>; 44,1 kHz vyžaduje tarif Pro. */
  outputFormat: string;
  baseUrl?: string;
  timeoutSec?: number;
  maxRetries?: number;
}

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

const DEFAULT_BASE_URL = "https://api.elevenlabs.io";

/**
 * ElevenLabs Text-to-Speech: POST /v1/text-to-speech/{voice_id}?output_format=…
 * Vrací WAV; formát `pcm_*` (surové 16bit mono vzorky) se zabalí do WAV hlavičky.
 * Opakuje pokus při 429 / 5xx / výpadku sítě (exponenciální čekání, respektuje Retry-After).
 */
export class ElevenLabsProvider implements TTSProvider {
  readonly name = "elevenlabs";
  readonly silent = false;
  readonly cacheKey: string;
  private readonly baseUrl: string;

  constructor(
    private readonly opts: ElevenLabsOptions,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    if (!opts.apiKey.trim()) throw new TTSError("Chybí ELEVENLABS_API_KEY.");
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.cacheKey = `elevenlabs|${opts.modelId}|${opts.outputFormat}`;
  }

  checkVoice(voice: VoiceProfile, speakerId: string): string | null {
    return voice.voiceId ? null : `„${speakerId}“ nemá v hlasovém profilu voiceId (ElevenLabs).`;
  }

  async synthesize(req: TTSRequest): Promise<Buffer> {
    const voiceId = req.voice.voiceId;
    if (!voiceId) throw new TTSError(this.checkVoice(req.voice, req.speakerId)!);

    const url = `${this.baseUrl}/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=${encodeURIComponent(this.opts.outputFormat)}`;
    const body: Record<string, unknown> = {
      text: req.text,
      model_id: this.opts.modelId,
      voice_settings: {
        stability: req.voice.stability,
        similarity_boost: req.voice.similarityBoost,
        style: req.voice.styleExaggeration,
        use_speaker_boost: true,
        speed: req.voice.speed,
      },
    };
    // multilingual_v2 language_code nepodporuje (jazyk pozná z textu).
    if (!this.opts.modelId.startsWith("eleven_multilingual_v2")) body.language_code = req.voice.language;
    if (req.previousText) body.previous_text = req.previousText;
    if (req.nextText) body.next_text = req.nextText;

    const maxRetries = this.opts.maxRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.request(url, body, req.speakerId);
      } catch (err) {
        const retryable = err instanceof TTSError ? err.retryable : true;
        if (!retryable || attempt >= maxRetries) {
          throw err instanceof TTSError ? err : new TTSError(`ElevenLabs: ${(err as Error).message}`, false, err);
        }
        const retryAfter = err instanceof RetryAfterError ? err.seconds : null;
        await this.sleep((retryAfter ?? 2 ** attempt) * 1000);
      }
    }
  }

  private async request(url: string, body: unknown, speakerId: string): Promise<Buffer> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: { "xi-api-key": this.opts.apiKey, "content-type": "application/json", accept: "audio/wav, application/octet-stream" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout((this.opts.timeoutSec ?? 60) * 1000),
      });
    } catch (err) {
      throw new TTSError(`ElevenLabs: síťová chyba (${(err as Error).message})`, true, err);
    }

    if (!res.ok) {
      const detail = await readErrorDetail(res);
      if (res.status === 429 || res.status >= 500) {
        const retryAfter = Number.parseFloat(res.headers.get("retry-after") ?? "");
        if (Number.isFinite(retryAfter)) throw new RetryAfterError(`ElevenLabs ${res.status}: ${detail}`, retryAfter);
        throw new TTSError(`ElevenLabs ${res.status}: ${detail}`, true);
      }
      if (res.status === 401) throw new TTSError(`ElevenLabs odmítl API klíč (401): ${detail}`);
      if (res.status === 404) throw new TTSError(`ElevenLabs nezná hlas postavy „${speakerId}“ (404): ${detail}. Zkontroluj voiceId.`);
      throw new TTSError(`ElevenLabs ${res.status} pro „${speakerId}“: ${detail}`);
    }

    const audio = Buffer.from(await res.arrayBuffer());
    if (audio.length === 0) throw new TTSError(`ElevenLabs vrátil prázdné audio pro „${speakerId}“.`, true);
    const [codec, rate] = this.opts.outputFormat.split("_");
    if (codec === "pcm") return encodeWav(audio, monoFormat(Number(rate)));
    parseWav(audio); // ověří, že je to opravdu WAV
    return audio;
  }
}

class RetryAfterError extends TTSError {
  constructor(
    message: string,
    readonly seconds: number,
  ) {
    super(message, true);
  }
}

async function readErrorDetail(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { detail?: { message?: string; status?: string } | string };
    if (typeof json.detail === "string") return json.detail;
    if (json.detail?.message) return json.detail.message;
  } catch {
    // není JSON
  }
  return text.slice(0, 300) || res.statusText;
}
