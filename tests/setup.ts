import { rm } from "node:fs/promises";
import { afterAll } from "vitest";
import { tempDirs } from "./helpers";

// Každý testovací soubor po sobě uklidí dočasné adresáře (jinak by se /tmp postupně zaplnil rendery).
afterAll(async () => {
  await Promise.all([...tempDirs].map((d) => rm(d, { recursive: true, force: true })));
  tempDirs.clear();
});
