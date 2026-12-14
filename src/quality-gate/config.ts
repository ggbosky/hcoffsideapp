import { z } from "zod";

/** Kontrola kvality před „video hotové“ a „čeká na schválení“ (config/operations.json › qualityGate). */
export const QualityGateConfigSchema = z.object({
  enforce: z
    .enum(["off", "warn", "block"])
    .describe("block = selhaná kontrola zastaví díl (krok selže), warn = jen zapíše výsledek, off = nekontroluje"),
  minBytes: z
    .object({
      audio: z.number().int().min(0).describe("Celá zvuková stopa a jednotlivé repliky (WAV)"),
      video: z.number().int().min(0).describe("episode.mp4"),
      subtitles: z.number().int().min(0),
      metadata: z.number().int().min(0).describe("JSON/TXT/MD soubory (manifest, plán, balíček, popis…)"),
      image: z.number().int().min(0).describe("Náhledový obrázek"),
    })
    .describe("Minimální velikost souborů – menší = prázdný/poškozený"),
  maxDriftSec: z.number().min(0).describe("Max. rozdíl délky videa a zvukové osy (s)"),
  timelineToleranceSec: z.number().min(0).describe("Tolerance časů scén mezi scénářem, vizuálním plánem a audiem (s)"),
  duration: z
    .object({
      targetSec: z.number().positive().nullable().describe("Cílová délka dílu; null = z kontroly tempa / audia (~480 s)"),
      warnTolerance: z.number().min(0).describe("Odchylka od cíle, od které se varuje (0.15 = ±15 %)"),
      failTolerance: z.number().min(0).describe("Odchylka od cíle, od které kontrola selže (0.5 = ±50 %)"),
    })
    .describe("Celková délka videa"),
  requireSubtitles: z.boolean(),
});

export type QualityGateConfig = z.infer<typeof QualityGateConfigSchema>;
