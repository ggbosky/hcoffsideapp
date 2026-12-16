import { readFileSync } from "node:fs";
import { z } from "zod";

const Sec = z.number().min(0);

/** Konfigurace zvukového studia (config/audio.json; jiná cesta: AUDIO_CONFIG). */
export const AudioConfigSchema = z.object({
  $schema: z.string().optional(),
  timeline: z.object({
    pauseBetweenLinesSec: Sec.describe("Pauza mezi replikami v jednom záběru"),
    shotLeadInSec: Sec.describe("Ticho na začátku záběru před první replikou"),
    shotTailSec: Sec.describe("Ticho po poslední replice záběru"),
    minShotSec: Sec.describe("Minimální délka záběru s dialogem"),
    respectScriptedShotDuration: z
      .boolean()
      .describe("true = záběr trvá aspoň tak dlouho, jak předepsal scénář (durationSec); false = délku určí repliky"),
    introTailSec: Sec.describe("Pauza mezi úvodem vypravěče a první scénou"),
    outroLeadSec: Sec.describe("Pauza mezi poslední scénou a výzvou k hlasování"),
  }),
  narration: z.object({
    intro: z.boolean(),
    outro: z.boolean(),
    introTemplate: z.string().describe("Proměnné: {hook} {series} {number} {title} {logline} – {hook} = háček dílu (první věta)"),
    pilotIntroTemplate: z
      .string()
      .default("{hook} {series}, pilotní díl.")
      .describe("Úvod PRVNÍHO dílu – představí seriál a jak funguje hlasování"),
    outroTemplate: z.string().describe("Proměnné: {question} {options}"),
    promoSentence: z.string().default("").describe("Promo věta na konci výzvy (doplní se z config/promo.json › spoken; jen hlavní díly)"),
    shortIntroTemplate: z.string().default("{series}, krátký díl {number}: {title}.").describe("Krátký denní díl (krok 9) – rychlý úvod"),
    shortOutroTemplate: z.string().default("{question} Hlasujte hned: {options}!").describe("Krátký denní díl – jasná volba na konci"),
    recapTemplate: z.string().default("Minule jste viděli: {recap}.").describe("Hlavní díl – rekapitulace krátkých dílů; {recap} = jejich shrnutí"),
  }),
  music: z.object({
    enabled: z.boolean().default(true).describe("Generovat hudbu (znělka, podkres, napětí) a přimíchat ji do dílu"),
    bpm: z.number().min(60).max(180).default(112).describe("Tempo generované hudby"),
    bedUnderScenes: z.boolean().default(true).describe("Jemný hudební podkres pod scénami bez vlastní hudby (díl nestojí v tichu)"),
    bedGainDb: z.number().default(-24).describe("Hlasitost podkresu pod scénami"),
    themeLabel: z.string(),
    gainDb: z.number(),
    duckingGainDb: z.number().max(0).describe("O kolik dB se hudba ztlumí pod mluveným slovem"),
    attackSec: Sec,
    releaseSec: Sec,
    fadeInSec: Sec,
    fadeOutSec: Sec,
  }),
  sfx: z.object({
    enabled: z.boolean().default(true).describe("Generovat zvukové efekty podle soundNotes (puk, píšťalka, dav, houkačka…)"),
    gainDb: z.number(),
    oneShotMaxSec: Sec,
    transitions: z.boolean().default(true).describe("Švih (whoosh) při přechodu mezi scénami"),
    transitionGainDb: z.number().default(-14),
    voteDing: z.boolean().default(true).describe("Cinknutí na začátku výzvy k hlasování"),
  }),
  tts: z.object({
    concurrency: z.number().int().min(1).max(8),
    cache: z.boolean().describe("Znovu použít klipy se stejným textem a hlasem (šetří kredity)"),
    elevenlabs: z.object({
      modelId: z.string(),
      outputFormat: z
        .string()
        .regex(/^(wav|pcm)_\d+$/, "Studio pracuje s WAV/PCM (přesné měření a spojování bez FFmpeg), např. wav_24000"),
      timeoutSec: z.number().positive(),
      maxRetries: z.number().int().min(0).max(6),
    }),
    gemini: z
      .object({
        modelId: z.string().default("gemini-2.5-flash-preview-tts").describe("Model Google Gemini s podporou řeči"),
        defaultVoice: z.string().default("Puck").describe("Hlas vypravěče a postav bez vlastního hlasu (Puck, Charon, Fenrir, Orus, Kore, Aoede, Leda…)"),
        voices: z.record(z.string(), z.string()).default({}).describe("Hlas Gemini podle id postavy ('narrator' = vypravěč)"),
        sampleRate: z.number().int().default(24000),
        timeoutSec: z.number().positive().default(90),
        maxRetries: z.number().int().min(0).max(6).default(3),
        requestsPerMinute: z.number().min(0).max(1000).default(0).describe("Zpomalení požadavků: bezplatný tarif Gemini = 3, placený o hodně víc; 0 = bez omezení"),
        rateLimitRetries: z.number().int().min(0).max(60).default(12).describe("Kolikrát počkat a opakovat po chybě 429 (limit za minutu)"),
      })
      .prefault({}),
    piper: z
      .object({
        dir: z.string().default("./tools/piper").describe("Složka s Piper TTS (npm run voices:install ji stáhne); PIPER_DIR ji přepíše"),
        model: z.string().default("cs_CZ-jirka-medium").describe("Hlasový model Piper (rhasspy/piper-voices)"),
        sampleRate: z.number().int().min(16000).max(48000).default(24000),
        timeoutSec: z.number().positive().default(60),
        noiseScale: z.number().min(0).max(1.5).default(0.667).describe("Variabilita intonace (vyšší = živější)"),
        noiseW: z.number().min(0).max(1.5).default(0.8).describe("Variabilita délky hlásek"),
        sentenceSilenceSec: z.number().min(0).max(1).default(0.15),
        voices: z
          .record(
            z.string(),
            z.object({
              pitch: z.number().min(-12).max(12).default(0).describe("Posun výšky v půltónech"),
              formant: z.enum(["preserved", "shifted"]).default("preserved").describe("preserved = zachová barvu hlasu; shifted = posune i barvu (ženský/dětský hlas)"),
              lengthScale: z.number().min(0.5).max(2).default(1).describe("Tempo navíc k voice.speed (vyšší = pomaleji)"),
              gainDb: z.number().min(-12).max(12).default(0),
              model: z.string().optional().describe("Jiný hlasový model jen pro tuto postavu"),
            }),
          )
          .default({})
          .describe("Úpravy hlasu podle postavy (klíč = id postavy, 'narrator' = vypravěč)"),
      })
      .prefault({}),
    mock: z.object({
      sampleRate: z.number().int().min(8000).max(48000),
      charsPerSecond: z.number().positive().describe("Odhad tempa řeči při rychlosti 1.0"),
    }),
  }),
  export: z.object({
    sceneStems: z.boolean().describe("Uložit dialogovou stopu každé scény (scene-001.wav…)"),
    fullMix: z.boolean().describe("Uložit celou dialogovou stopu dílu"),
    soundtrackMix: z.boolean().default(true).describe("Uložit finální mix (hlasy + hudba + efekty) – použije ho render videa"),
  }),
});

export type AudioConfig = z.infer<typeof AudioConfigSchema>;

export function loadAudioConfig(file: string): AudioConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci zvuku ${file}: ${(err as Error).message}`);
  }
  const parsed = AudioConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace zvuku ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
