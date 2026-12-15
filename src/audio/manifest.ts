import { z } from "zod";

const Sec = z.number().min(0);
const Span = { startTimeSeconds: Sec, endTimeSeconds: Sec, durationSeconds: Sec };

export const DialogueCueSchema = z.object({
  id: z.string(),
  sceneNumber: z.number().int(),
  shotNumber: z.number().int(),
  lineIndex: z.number().int(),
  characterId: z.string(),
  speaker: z.string(),
  voiceId: z.string().nullable(),
  text: z.string().describe("Text poslaný do TTS (bez scénických poznámek)"),
  emotion: z.string(),
  delivery: z.string(),
  audioFilePath: z.string(),
  cached: z.boolean(),
  ...Span,
});

export const NarrationCueSchema = z.object({
  id: z.enum(["narration-intro", "narration-outro"]),
  kind: z.enum(["intro", "outro"]),
  speaker: z.string(),
  voiceId: z.string().nullable(),
  text: z.string(),
  audioFilePath: z.string(),
  cached: z.boolean(),
  ...Span,
});

export const SfxCueSchema = z.object({
  id: z.string(),
  sceneNumber: z.number().int(),
  shotNumber: z.number().int(),
  description: z.string().describe("Popis zvuku ze scénáře (soundNotes)"),
  kind: z.enum(["one-shot", "ambience"]),
  gainDb: z.number(),
  audioFilePath: z.string().nullable().describe("Doplní knihovna SFX / generátor zvuků; zatím null"),
  ...Span,
});

export const MusicCueSchema = z.object({
  id: z.string(),
  description: z.string(),
  sceneNumber: z.number().int().nullable(),
  gainDb: z.number(),
  ducking: z.literal(true).describe("Hudba se pod mluveným slovem ztlumí (viz ducking.regions)"),
  duckingGainDb: z.number(),
  fadeInSec: Sec,
  fadeOutSec: Sec,
  audioFilePath: z.string().nullable(),
  ...Span,
});

/** audio-manifest.json – časová osa všech zvukových stop dílu pro budoucí render. */
export const AudioManifestSchema = z.object({
  version: z.literal(1),
  episodeId: z.string(),
  title: z.string(),
  generatedAt: z.string(),
  provider: z.string(),
  silent: z.boolean(),
  sampleRate: z.number().int(),
  channels: z.number().int(),
  totalDurationSeconds: Sec,
  targetDurationSeconds: Sec,
  settings: z.object({
    pauseBetweenLinesSec: Sec,
    shotLeadInSec: Sec,
    shotTailSec: Sec,
    minShotSec: Sec,
    respectScriptedShotDuration: z.boolean(),
  }),
  fullMixPath: z.string().nullable(),
  mixPath: z.string().nullable().optional().describe("Finální mix: hlasy + hudba + efekty (episode-mix.wav)"),
  scenes: z.array(z.object({ sceneNumber: z.number().int(), locationId: z.string(), audioFilePath: z.string().nullable(), ...Span })),
  shots: z.array(z.object({ sceneNumber: z.number().int(), shotNumber: z.number().int(), scriptedDurationSec: Sec, ...Span })),
  tracks: z.object({
    dialogue: z.array(DialogueCueSchema),
    narration: z.array(NarrationCueSchema),
    sfx: z.array(SfxCueSchema),
    music: z.array(MusicCueSchema),
  }),
  ducking: z.object({
    gainDb: z.number(),
    attackSec: Sec,
    releaseSec: Sec,
    regions: z.array(z.object({ startTimeSeconds: Sec, endTimeSeconds: Sec })).describe("Úseky s mluveným slovem"),
  }),
  warnings: z.array(z.string()),
});

export type AudioManifest = z.infer<typeof AudioManifestSchema>;
export type DialogueCue = z.infer<typeof DialogueCueSchema>;
export type NarrationCue = z.infer<typeof NarrationCueSchema>;
export type SfxCue = z.infer<typeof SfxCueSchema>;
export type MusicCue = z.infer<typeof MusicCueSchema>;
