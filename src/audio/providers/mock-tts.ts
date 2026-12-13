import type { VoiceProfile } from "../../domain";
import type { TTSProvider, TTSRequest } from "../tts-provider";
import { encodeWav, monoFormat, silencePcm } from "../wav";

export interface MockTTSOptions {
  sampleRate: number;
  /** Znaky za sekundu při rychlosti 1.0. */
  charsPerSecond: number;
}

/**
 * Offline TTS pro vývoj a testy: vrátí validní TICHÝ WAV, jehož délka odpovídá
 * odhadu podle počtu znaků a rychlosti hlasu postavy. Celá pipeline tak běží zdarma.
 */
export class MockTTSProvider implements TTSProvider {
  readonly name = "mock";
  readonly silent = true;
  readonly cacheKey: string;

  constructor(private readonly opts: MockTTSOptions) {
    this.cacheKey = `mock|${opts.sampleRate}|${opts.charsPerSecond}`;
  }

  checkVoice(): string | null {
    return null; // mock nepotřebuje voiceId
  }

  /** Odhad délky repliky v sekundách. */
  estimateSeconds(text: string, voice: Pick<VoiceProfile, "speed">): number {
    const chars = text.trim().length;
    return Math.max(0.6, chars / (this.opts.charsPerSecond * voice.speed) + 0.25);
  }

  async synthesize(req: TTSRequest): Promise<Buffer> {
    const format = monoFormat(this.opts.sampleRate);
    const frames = Math.round(this.estimateSeconds(req.text, req.voice) * format.sampleRate);
    return encodeWav(silencePcm(frames, format), format);
  }
}
