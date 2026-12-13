import { z } from "zod";

/** ISO 8601 časové razítko (např. 2026-12-13T10:00:00.000Z). */
export const IsoDateSchema = z.string().describe("ISO 8601 datum a čas");

/** Hodnota příznaku světa – jednoduché skalární typy, aby šly snadno předat LLM i UI. */
export const FlagValueSchema = z.union([z.string(), z.number(), z.boolean()]);
export type FlagValue = z.infer<typeof FlagValueSchema>;

/** Slug ID (malá písmena, číslice, pomlčky) – stabilní klíč pro postavy, lokace, milníky. */
export const SlugSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "ID musí být slug (a-z, 0-9, -)");
