import type { AppConfig } from "../config";
import { ElevenLabsProvider } from "./providers/elevenlabs-tts";
import { MockTTSProvider } from "./providers/mock-tts";
import type { TTSProvider } from "./tts-provider";

export * from "./config";
export * from "./manifest";
export * from "./measure";
export * from "./sound-design";
export * from "./studio";
export * from "./timeline";
export * from "./tts-provider";
export * from "./voices";
export * from "./wav";
export { ElevenLabsProvider, MockTTSProvider };

/** auto = ElevenLabs, je-li ELEVENLABS_API_KEY; jinak tichý mock. */
export function createTTSProvider(config: AppConfig): TTSProvider {
  const { provider, elevenLabsApiKey } = config.tts;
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
  return new MockTTSProvider(audio.mock);
}
