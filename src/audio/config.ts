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
    introTemplate: z.string().describe("Proměnné: {series} {number} {title} {logline}"),
    outroTemplate: z.string().describe("Proměnné: {question} {options}"),
    shortIntroTemplate: z.string().default("{series}, krátký díl {number}: {title}.").describe("Krátký denní díl (krok 9) – rychlý úvod"),
    shortOutroTemplate: z.string().default("{question} Hlasujte hned: {options}!").describe("Krátký denní díl – jasná volba na konci"),
    recapTemplate: z.string().default("Minule jste viděli: {recap}.").describe("Hlavní díl – rekapitulace krátkých dílů; {recap} = jejich shrnutí"),
  }),
  music: z.object({
    themeLabel: z.string(),
    gainDb: z.number(),
    duckingGainDb: z.number().max(0).describe("O kolik dB se hudba ztlumí pod mluveným slovem"),
    attackSec: Sec,
    releaseSec: Sec,
    fadeInSec: Sec,
    fadeOutSec: Sec,
  }),
  sfx: z.object({
    gainDb: z.number(),
    oneShotMaxSec: Sec,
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
    mock: z.object({
      sampleRate: z.number().int().min(8000).max(48000),
      charsPerSecond: z.number().positive().describe("Odhad tempa řeči při rychlosti 1.0"),
    }),
  }),
  export: z.object({
    sceneStems: z.boolean().describe("Uložit dialogovou stopu každé scény (scene-001.wav…)"),
    fullMix: z.boolean().describe("Uložit celou dialogovou stopu dílu"),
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
