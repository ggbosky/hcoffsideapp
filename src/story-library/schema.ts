import { readFileSync } from "node:fs";
import { z } from "zod";
import { FlagValueSchema, SlugSchema } from "../domain/common";

/*
 * Katalog nápadů pro další díly (krok 8) – config/story-library.json.
 * Záložní nápady na scény, zvraty, hlasovací dilemata a nouzová řešení. Generátor dostane vždy jen
 * pár položek, které se v posledních dílech neobjevily (a s jinými motivy/tagy), takže ani dlouhá série
 * neopakuje pořád stejná klišé. Použití se eviduje ve stavu světa (world.community.libraryUsage).
 */

export const LibraryRequirementsSchema = z.object({
  characters: z.array(SlugSchema).default([]).describe("Postavy, které musí být aktivní"),
  locations: z.array(SlugSchema).default([]).describe("Lokace, které musí ve světě existovat"),
  flags: z.record(z.string(), FlagValueSchema).default({}).describe("Příznaky světa, které musí mít danou hodnotu"),
  notFlags: z.array(z.string()).default([]).describe("Příznaky, které NESMÍ být nastavené (např. už se to stalo)"),
});

const ItemBase = {
  id: SlugSchema,
  title: z.string().min(1).max(100),
  text: z.string().min(1).max(500),
  tags: z.array(z.string()).min(1).describe("Motivy – podle nich se hlídá, aby se po sobě neopakovalo totéž"),
  requires: LibraryRequirementsSchema.default({ characters: [], locations: [], flags: {}, notFlags: [] }),
  weight: z.number().min(0).max(10).default(1).describe("Relativní četnost výběru"),
};

export const LibraryItemSchema = z.object(ItemBase);

export const LibraryDilemmaOptionSchema = z.object({
  label: z.string().min(1).max(100),
  description: z.string().max(300),
  cost: z.number().min(0).max(400),
  treasuryDelta: z.number().min(-100).max(200).default(0),
  unlockMilestoneIds: z.array(SlugSchema).default([]),
  fallbackLabel: z.string().max(100),
  fallbackDescription: z.string().max(300),
  fallbackCost: z.number().min(0).default(0),
});

export const LibraryDilemmaSchema = z.object({
  ...ItemBase,
  question: z.string().min(1).max(200),
  context: z.string().max(400),
  options: z.array(LibraryDilemmaOptionSchema).min(2).max(4),
});

export const StoryLibrarySchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1),
  scenes: z.array(LibraryItemSchema),
  twists: z.array(LibraryItemSchema),
  dilemmas: z.array(LibraryDilemmaSchema),
  fallbacks: z.array(LibraryItemSchema),
}).superRefine((lib, ctx) => {
  const seen = new Set<string>();
  for (const key of ["scenes", "twists", "dilemmas", "fallbacks"] as const) {
    lib[key].forEach((item, i) => {
      if (seen.has(item.id)) ctx.addIssue({ code: "custom", message: `Duplicitní ID položky „${item.id}“`, path: [key, i, "id"] });
      seen.add(item.id);
    });
  }
});

export type LibraryItem = z.infer<typeof LibraryItemSchema>;
export type LibraryDilemma = z.infer<typeof LibraryDilemmaSchema>;
export type StoryLibrary = z.infer<typeof StoryLibrarySchema>;
export type LibraryKind = "scene" | "twist" | "dilemma" | "fallback";

export const LIBRARY_SECTIONS = { scene: "scenes", twist: "twists", dilemma: "dilemmas", fallback: "fallbacks" } as const;

export function parseStoryLibrary(raw: unknown, source = "config/story-library.json"): StoryLibrary {
  const parsed = StoryLibrarySchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatný katalog nápadů ${source}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function loadStoryLibrary(file: string): StoryLibrary {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst katalog nápadů ${file}: ${(err as Error).message}`);
  }
  return parseStoryLibrary(raw, file);
}
