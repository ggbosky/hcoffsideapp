import type { AppConfig } from "../config";
import { ElevenLabsProvider } from "./providers/elevenlabs-tts";
import { GeminiProvider } from "./providers/gemini-tts";
import { MockTTSProvider } from "./providers/mock-tts";
import { PiperProvider } from "./providers/piper-tts";
import path from "node:path";
import { piperStatus } from "./piper-install";
import { findFfmpeg } from "../renderer/ffmpeg";
import type { TTSProvider } from "./tts-provider";

export * from "./config";
export * from "./manifest";
export * from "./measure";
export * from "./piper-install";
export * from "./sound-design";
export * from "./soundtrack";
export * from "./synth";
export * from "./studio";
export * from "./timeline";
export * from "./tts-provider";
export * from "./voices";
export * from "./wav";
export * from "./alignment";
export * from "./recording";
export * from "./voiceover";
export { ElevenLabsProvider, GeminiProvider, MockTTSProvider, PiperProvider };
export { styleDirection } from "./providers/gemini-tts";
export { emotionShape, normalizeWav, type PiperOptions, type PiperVoiceTuning } from "./providers/piper-tts";

/** Piper z nainstalované složky (tools/piper); null, pokud ještě není stažený. */
export function createPiperProvider(config: AppConfig): PiperProvider | null {
  const p = config.audio.tts.piper;
  const status = piperStatus(config.tts.piperDir, p.model);
  if (!status.installed) return null;
  return new PiperProvider({
    command: [status.executable],
    modelPath: status.modelPath,
    voicesDir: path.join(config.tts.piperDir, "voices"),
    ffmpegPath: async () => (await findFfmpeg(config.render.ffmpegPath))?.path ?? null,
    sampleRate: p.sampleRate,
    timeoutSec: p.timeoutSec,
    noiseScale: p.noiseScale,
    noiseW: p.noiseW,
    sentenceSilenceSec: p.sentenceSilenceSec,
    voices: p.voices,
  });
}

/**
 * auto = ElevenLabs, je-li ELEVENLABS_API_KEY; jinak Google Gemini (hlas Puck), je-li GEMINI_API_KEY; jinak Piper (offline české hlasy zdarma),
 * je-li stažený (npm run voices:install); jinak tichý mock.
 */
export function createTTSProvider(config: AppConfig): TTSProvider {
  const { provider, elevenLabsApiKey, geminiApiKey } = config.tts;
  const audio = config.audio.tts;
  const useEleven = provider === "elevenlabs" || (provider === "auto" && Boolean(elevenLabsApiKey));
  if (useEleven) {
    return new ElevenLabsProvider({
      apiKey: elevenLabsApiKey ?? "",
      modelId: audio.elevenlabs.modelId,
      outputFormat: audio.elevenlabs.outputFormat,
      timeoutSec: audio.elevenlabs.timeoutSec,
      maxRetries: audio.elevenlabs.maxRetries,
    });
  }
  const useGemini = provider === "gemini" || (provider === "auto" && Boolean(geminiApiKey));
  if (useGemini) {
    const g = audio.gemini;
    return new GeminiProvider({ apiKey: geminiApiKey ?? "", modelId: g.modelId, defaultVoice: g.defaultVoice, voices: g.voices, sampleRate: g.sampleRate, timeoutSec: g.timeoutSec, maxRetries: g.maxRetries, requestsPerMinute: g.requestsPerMinute, rateLimitRetries: g.rateLimitRetries });
  }
  if (provider === "piper" || provider === "auto") {
    const piper = createPiperProvider(config);
    if (piper) return piper;
  }
  return new MockTTSProvider(audio.mock);
}
