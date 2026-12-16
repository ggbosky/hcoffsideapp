import path from "node:path";
import type { AppConfig } from "../config";
import type { VisualConfig } from "./config";
import { LocalAssetProvider, type VisualAssetProvider } from "./assets";
import { ExternalImageProvider, OpenAIImageClient } from "./providers/external-image";
import { GeminiImageClient } from "./providers/gemini-image";

export * from "./assets";
export * from "./compose";
export * from "./config";
export * from "./expressions";
export * from "./layout";
export * from "./plan";
export * from "./raster";
export * from "./svg";
export { ExternalImageProvider, OpenAIImageClient, type ImageClient, type ExternalImageOptions } from "./providers/external-image";
export { GeminiImageClient } from "./providers/gemini-image";

/**
 * Vizuální knihovna: lokální obrázky + zástupné PNG; s IMAGE_PROVIDER=openai (nebo auto a OPENAI_API_KEY)
 * se chybějící pozadí a postavy vygenerují a uloží do knihovny.
 * Nový provider se vytváří pro každý běh (limit obrázků a upozornění platí na jeden render).
 */
export function createVisualAssetProvider(config: AppConfig, override?: { maxImagesPerRun?: number; expressions?: VisualConfig["external"]["generateExpressions"] }): VisualAssetProvider {
  const local = new LocalAssetProvider({
    assetsDir: config.images.assetsDir,
    placeholderDir: path.join(config.outputDir, ".visual-cache", "placeholders"),
  });
  const { provider, openAiApiKey } = config.images;
  const ext = config.visual.external;
  const opts = { style: ext.style, generateExpressions: override?.expressions ?? ext.generateExpressions, maxImagesPerRun: override?.maxImagesPerRun ?? ext.maxImagesPerRun };
  // Gemini jen výslovně (IMAGE_PROVIDER=gemini): klíč se používá i na hlasy zdarma a obrázky se platí.
  if (provider === "gemini") {
    if (!config.tts.geminiApiKey) return local; // bez klíče kreslí vestavěné postavy, render nespadne
    return new ExternalImageProvider(local, new GeminiImageClient({ apiKey: config.tts.geminiApiKey, model: ext.geminiModel, timeoutSec: ext.timeoutSec, ffmpegPath: config.render.ffmpegPath }), opts);
  }
  const useOpenAI = provider === "openai" || (provider === "auto" && Boolean(openAiApiKey));
  if (!useOpenAI) return local;
  return new ExternalImageProvider(local, new OpenAIImageClient({ apiKey: openAiApiKey ?? "", model: ext.model, quality: ext.quality, timeoutSec: ext.timeoutSec }), opts);
}
