import { z } from "zod";
import { SlugSchema } from "./common";

export const RelationshipSchema = z.object({
  characterId: SlugSchema,
  kind: z.string().describe("Typ vztahu, např. 'rival', 'kamarád', 'nadřízený'"),
  note: z.string(),
});

/** Zástupná pole pro budoucí TTS – vyplní modul `audio`. */
export const VoiceProfileSchema = z.object({
  provider: z.string().nullable().describe("Např. 'elevenlabs'; null = zatím nepřiřazeno"),
  voiceId: z.string().nullable(),
  style: z.string().describe("Slovní popis hlasu pro casting / TTS prompt"),
  language: z.string(),
});

/** Zástupná pole pro budoucí generování obrazu – vyplní modul `visual`. */
export const VisualProfileSchema = z.object({
  provider: z.string().nullable(),
  referenceImages: z.array(z.string()).describe("Cesty/URL referenčních obrázků (character sheet)"),
  palette: z.array(z.string()).describe("Hex barvy postavy"),
  styleNotes: z.string().describe("Popis vzhledu pro image prompt"),
});

export const CharacterSchema = z.object({
  id: SlugSchema,
  name: z.string(),
  nickname: z.string().nullable(),
  role: z.string().describe("Dramatická role: protagonist, antagonist, supporting, comic-relief, mascot…"),
  description: z.string(),
  personality: z.array(z.string()),
  catchphrases: z.array(z.string()),
  constraints: z.array(z.string()).describe("Co postava nikdy neudělá / neřekne – závazné pro generátor"),
  canSpeak: z.boolean().describe("false = postava nemluví (jen zvuky/pantomima)"),
  status: z.enum(["active", "absent", "retired"]),
  relationships: z.array(RelationshipSchema),
  voice: VoiceProfileSchema,
  visual: VisualProfileSchema,
});

export const CharacterListSchema = z.array(CharacterSchema);

export type Character = z.infer<typeof CharacterSchema>;
