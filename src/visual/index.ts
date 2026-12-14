import path from "node:path";
import type { AppConfig } from "../config";
import { LocalAssetProvider, type VisualAssetProvider } from "./assets";
import { ExternalImageProvider, OpenAIImageClient } from "./providers/external-image";

export * from "./assets";
export * from "./compose";
export * from "./config";
export * from "./expressions";
export * from "./layout";
export * from "./plan";
export * from "./raster";
export * from "./svg";
export { ExternalImageProvider, OpenAIImageClient, type ImageClient, type ExternalImageOptions } from "./providers/external-image";

/**
 * Vizuální knihovna: lokální obrázky + zástupné PNG; s IMAGE_PROVIDER=openai (nebo auto a OPENAI_API_KEY)
 * se chybějící pozadí a postavy vygenerují a uloží do knihovny.
 * Nový provider se vytváří pro každý běh (limit obrázků a upozornění platí na jeden render).
 */
export function createVisualAssetProvider(config: AppConfig): VisualAssetProvider {
  const local = new LocalAssetProvider({
    assetsDir: config.images.assetsDir,
    placeholderDir: path.join(config.outputDir, ".visual-cache", "placeholders"),
  });
  const { provider, openAiApiKey } = config.images;
  const useOpenAI = provider === "openai" || (provider === "auto" && Boolean(openAiApiKey));
  if (!useOpenAI) return local;
  const ext = config.visual.external;
  return new ExternalImageProvider(
    local,
    new OpenAIImageClient({ apiKey: openAiApiKey ?? "", model: ext.model, quality: ext.quality, timeoutSec: ext.timeoutSec }),
    { style: ext.style, generateExpressions: ext.generateExpressions, maxImagesPerRun: ext.maxImagesPerRun },
  );
}
