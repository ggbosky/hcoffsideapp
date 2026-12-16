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

/** Rozložení pro jeden poměr stran: rozměry (neuvedené → 16:9 z `video`/`preview`, 9:16 prohozené) a úpravy velikostí. */
const ProfileSchema = z.object({
  width: Size.optional().describe("Šířka finálního videa v tomto poměru stran"),
  height: Size.optional(),
  previewWidth: Size.optional(),
  previewHeight: Size.optional(),
  characters: z
    .object({
      wideHeight: z.number().min(0.1).max(1.5),
      mediumHeight: z.number().min(0.1).max(1.5),
      closeUpHeight: z.number().min(0.1).max(2.5),
    })
    .partial()
    .optional()
    .describe("Výšky postav pro tento formát (jinak z `characters`)"),
  subtitles: z
    .object({
      maxCharsPerLine: z.number().int().min(10).max(80),
      fontSize: z.number().min(0.01).max(0.1),
    })
    .partial()
    .optional()
    .describe("Titulky pro tento formát (užší řádky na výšku)"),
});
export type RenderProfile = z.infer<typeof ProfileSchema>;

const DEFAULT_PROFILES = {
  "16:9": {},
  "9:16": {
    width: 1080,
    height: 1920,
    previewWidth: 540,
    previewHeight: 960,
    characters: { wideHeight: 0.4, mediumHeight: 0.52, closeUpHeight: 0.62 },
    subtitles: { maxCharsPerLine: 26, fontSize: 0.028 },
  },
};

/** Konfigurace vizuální vrstvy a střižny (config/visual.json; jiná cesta: VISUAL_CONFIG). */
export const VisualConfigSchema = z.object({
  $schema: z.string().optional(),
  video: OutputSchema.extend({ audioBitrate: z.string().regex(/^\d+k$/) }),
  preview: OutputSchema.extend({ seconds: z.number().min(1).max(600).describe("Délka rychlého náhledu od začátku dílu") }),
  camera: z.object({
    maxZoom: z.number().min(1).max(1.5).describe("Nájezd/odjezd: maximální přiblížení"),
    panZoom: z.number().min(1).max(1.5).describe("Přiblížení při bočním posunu (aby byl kam posouvat)"),
    punchInZoom: z.number().min(1).max(1.4).default(1.14).describe("Střihový „punch-in“ na emotivní repliky (1 = vypnuto)"),
    punchInGapSec: z.number().min(0).max(60).default(7).describe("Nejmenší odstup dvou punch-inů (aby nebyly otravné)"),
  }),
  transitions: z.object({
    fadeSec: Sec.max(2).describe("Prolnutí přes černou mezi segmenty"),
    stinger: z.boolean().default(true).describe("Přechod mezi scénami: přes obraz přejede pruh v klubových barvách (místo stmívačky)"),
    stingerSec: z.number().min(0.2).max(1.5).default(0.5).describe("Délka celého přechodu (půlka na konci scény, půlka na začátku další)"),
  }),
  promo: z
    .object({
      heading: z.string(),
      pitch: z.string(),
      sec: z.number().min(0).max(20),
      rows: z.array(z.object({ label: z.string(), value: z.string().optional(), tone: z.enum(["ok", "warn", "muted", "accent"]).optional() })),
    })
    .nullable()
    .default(null)
    .describe("Karta obchodu a sítí na konci dílu (doplní se z config/promo.json)"),
  lipSync: z.boolean().default(true).describe("Mluvčí otvírá a zavírá pusu podle hlasu v dialogové stopě (nahraný hlas i TTS)"),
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
    karaoke: z.boolean().default(true).describe("Zvýrazňovat právě vyslovované slovo (časování podle hlasu)"),
    highlightColor: z.string().default("#ffd23f").describe("Barva právě vyslovovaného slova"),
  }),
  profiles: z
    .object({ "16:9": ProfileSchema, "9:16": ProfileSchema })
    .default(DEFAULT_PROFILES)
    .describe("Renderovací profily: 16:9 (hlavní díl) a 9:16 (krátké díly a upoutávky na mobilní platformy)"),
  boards: z.object({ sceneBoardSec: Sec.describe("Jak dlouho je informační tabule na začátku scény vidět") }),
  assets: z.object({
    dir: z.string().describe("Vizuální knihovna (pozadí, postavy); jiná cesta: VISUAL_ASSETS_DIR"),
    storyboardWidth: z.number().int().min(160).max(1920),
  }),
  external: z.object({
    provider: z.enum(["openai", "gemini"]).default("openai").describe("Výchozí služba pro IMAGE_PROVIDER=auto"),
    model: z.string().describe("Model OpenAI pro generování obrázků, např. gpt-image-2"),
    geminiModel: z.string().default("gemini-2.5-flash-image").describe("Model Gemini pro obrázky (IMAGE_PROVIDER=gemini)"),
    quality: z.enum(["low", "medium", "high", "auto"]),
    timeoutSec: z.number().positive(),
    maxImagesPerRun: z.number().int().min(0).max(100).describe("Pojistka proti nečekané útratě"),
    generateExpressions: z.array(ExpressionSchema).min(1).describe("Které výrazy postav generovat; ostatní použijí neutral"),
    style: z.string().describe("Společný styl do všech promptů (konzistence)"),
  }),
});

export type VisualConfig = z.infer<typeof VisualConfigSchema>;
export type OutputSettings = z.infer<typeof OutputSchema>;

/**
 * Výstupní nastavení pro poměr stran: kódování z `video`/`preview`, rozměry z profilu.
 * 16:9 bez rozměrů v profilu = `video.width×height`; 9:16 bez rozměrů = prohozené rozměry 16:9.
 */
export function outputFor(config: VisualConfig, aspect: "16:9" | "9:16", kind: "video" | "preview"): OutputSettings {
  const base = kind === "video" ? config.video : config.preview;
  const p = config.profiles[aspect];
  const w = kind === "video" ? p.width : p.previewWidth;
  const h = kind === "video" ? p.height : p.previewHeight;
  if (w && h) return { ...base, width: w, height: h };
  return aspect === "16:9" ? { ...base } : { ...base, width: base.height, height: base.width };
}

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
