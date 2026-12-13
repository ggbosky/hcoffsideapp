import type { AppConfig } from "../config";
import { StubPublisher } from "./publisher/stub-publisher";
import type { ProductionProviders } from "./types";

export * from "./types";

/**
 * Registr poskytovatelů. Novou službu přidáš tak, že implementuješ rozhraní z ./types
 * a zaregistruješ ji sem pod jménem, které pak vybereš proměnnou prostředí (např. PUBLISHER=…).
 */
type Registry = { [K in keyof ProductionProviders]: Record<string, () => ProductionProviders[K]> };

const registry: Registry = {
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
    publisher: resolve("publisher", config.providers.publisher),
  };
}
