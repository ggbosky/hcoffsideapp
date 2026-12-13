import type { AppConfig } from "../config";
import { StubAudioProvider } from "./audio/stub-audio";
import { StubPublisher } from "./publisher/stub-publisher";
import { StubRenderer } from "./renderer/stub-renderer";
import type { ProductionProviders } from "./types";
import { StubVisualProvider } from "./visual/stub-visual";

export * from "./types";

/**
 * Registr poskytovatelů. Novou službu přidáš tak, že implementuješ rozhraní z ./types
 * a zaregistruješ ji sem pod jménem, které pak vybereš proměnnou prostředí (např. AUDIO_PROVIDER=elevenlabs).
 */
type Registry = { [K in keyof ProductionProviders]: Record<string, () => ProductionProviders[K]> };

const registry: Registry = {
  audio: { stub: () => new StubAudioProvider() },
  visual: { stub: () => new StubVisualProvider() },
  renderer: { stub: () => new StubRenderer() },
  publisher: { stub: () => new StubPublisher() },
};

function resolve<K extends keyof ProductionProviders>(kind: K, name: string): ProductionProviders[K] {
  const factories: Record<string, () => ProductionProviders[K]> = registry[kind];
  const factory = factories[name];
  if (!factory) throw new Error(`Neznámý ${kind} provider "${name}". Dostupné: ${Object.keys(factories).join(", ")}`);
  return factory();
}

export function createProviders(config: AppConfig): ProductionProviders {
  return {
    audio: resolve("audio", config.providers.audio),
    visual: resolve("visual", config.providers.visual),
    renderer: resolve("renderer", config.providers.renderer),
    publisher: resolve("publisher", config.providers.publisher),
  };
}
