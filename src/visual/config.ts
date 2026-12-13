import { readFileSync } from "node:fs";
import { z } from "zod";
import { ExpressionSchema } from "../domain";

const Sec = z.number().min(0);
const Size = z.number().int().min(64).max(7680).refine((n) => n % 2 === 0, "Rozměr videa musí být sudý (H.264)");

const OutputSchema = z.object({
  width: Size,
  height: Size,
  fps: z.number().int().min(1).max(60),
  crf: z.number().int().min(0).max(51).describe("Kvalita H.264 (nižší = lepší, větší soubor)"),
  preset: z.enum(["ultrafast", "superfast", "veryfast", "faster", "fast", "medium", "slow", "slower", "veryslow"]),
  supersample: z.number().min(1).max(3).describe("Vrstva scény se kreslí ve vyšším rozlišení – plynulejší pohyb kamery"),
});

/** Konfigurace vizuální vrstvy a střižny (config/visual.json; jiná cesta: VISUAL_CONFIG). */
export const VisualConfigSchema = z.object({
  $schema: z.string().optional(),
  video: OutputSchema.extend({ audioBitrate: z.string().regex(/^\d+k$/) }),
  preview: OutputSchema.extend({ seconds: z.number().min(1).max(600).describe("Délka rychlého náhledu od začátku dílu") }),
  camera: z.object({
    maxZoom: z.number().min(1).max(1.5).describe("Nájezd/odjezd: maximální přiblížení"),
    panZoom: z.number().min(1).max(1.5).describe("Přiblížení při bočním posunu (aby byl kam posouvat)"),
  }),
  transitions: z.object({ fadeSec: Sec.max(2).describe("Prolnutí přes černou mezi segmenty") }),
  characters: z.object({
    wideHeight: z.number().min(0.1).max(1.5).describe("Výška postavy v celku (podíl výšky obrazu)"),
    mediumHeight: z.number().min(0.1).max(1.5),
    closeUpHeight: z.number().min(0.1).max(2.5),
    speakerScale: z.number().min(1).max(1.5).describe("Zvětšení mluvící postavy"),
    dimOthers: z.number().min(0).max(1).describe("Jas/neprůhlednost nemluvících postav"),
    mergeGapSec: Sec.describe("Kratší pauza mezi replikami nepřepne zvýraznění na „nikdo nemluví“"),
  }),
  subtitles: z.object({
    burnIn: z.boolean().describe("Vypálit titulky do obrazu"),
    softTrack: z.boolean().describe("Přidat titulky i jako vypínatelnou stopu MP4"),
    showSpeaker: z.boolean(),
    maxCharsPerLine: z.number().int().min(10).max(80),
    maxLines: z.number().int().min(1).max(3),
    fontSize: z.number().min(0.02).max(0.1).describe("Velikost písma jako podíl výšky obrazu"),
    holdSec: Sec.describe("Jak dlouho titulek zůstane po konci repliky"),
  }),
  boards: z.object({ sceneBoardSec: Sec.describe("Jak dlouho je informační tabule na začátku scény vidět") }),
  assets: z.object({
    dir: z.string().describe("Vizuální knihovna (pozadí, postavy); jiná cesta: VISUAL_ASSETS_DIR"),
    storyboardWidth: z.number().int().min(160).max(1920),
  }),
  external: z.object({
    provider: z.literal("openai"),
    model: z.string().describe("Model pro generování obrázků, např. gpt-image-2"),
    quality: z.enum(["low", "medium", "high", "auto"]),
    timeoutSec: z.number().positive(),
    maxImagesPerRun: z.number().int().min(0).max(100).describe("Pojistka proti nečekané útratě"),
    generateExpressions: z.array(ExpressionSchema).min(1).describe("Které výrazy postav generovat; ostatní použijí neutral"),
    style: z.string().describe("Společný styl do všech promptů (konzistence)"),
  }),
});

export type VisualConfig = z.infer<typeof VisualConfigSchema>;
export type OutputSettings = z.infer<typeof OutputSchema>;

export function loadVisualConfig(file: string): VisualConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci obrazu ${file}: ${(err as Error).message}`);
  }
  const parsed = VisualConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace obrazu ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
