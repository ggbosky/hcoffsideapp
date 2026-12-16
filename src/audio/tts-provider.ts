import type { VoiceProfile } from "../domain";

/** Požadavek na namluvení jedné repliky. */
export interface TTSRequest {
  /** Klíč klipu ve scénáři ("intro", "outro" nebo lineKey) – nahrávka z mikrofonu podle něj vybírá střih. */
  key?: string;
  text: string;
  voice: VoiceProfile;
  /** Kdo mluví (postava nebo "narrator") – pro chybové hlášky a logy. */
  speakerId: string;
  emotion: string;
  delivery: string;
  /** Okolní repliky – poskytovatel je může použít pro plynulejší intonaci. */
  previousText?: string;
  nextText?: string;
}

/**
 * Adapter pro TTS službu. Implementace vrací vždy WAV (PCM 16 bit) – studio tak umí
 * přesně změřit délku a skládat stopy bez externích nástrojů.
 */
export interface TTSProvider {
  readonly name: string;
  /** true = výstup je jen tiché zástupné audio (mock). */
  readonly silent: boolean;
  /** Mění se s ním výstup (model, formát…) – součást klíče cache. */
  readonly cacheKey: string;
  /** true = výstup nezávisí jen na textu (vlastní nahrávka) – studio ho nesmí brát z cache ani do ní ukládat. */
  readonly noCache?: boolean;
  /** Ověří, že hlas jde použít (např. má voiceId). Vrací chybovou hlášku, nebo null. */
  checkVoice(voice: VoiceProfile, speakerId: string): string | null;
  synthesize(req: TTSRequest): Promise<Buffer>;
}

export class TTSError extends Error {
  override readonly name = "TTSError";
  constructor(
    message: string,
    readonly retryable = false,
    override readonly cause?: unknown,
  ) {
    super(message);
  }
}
