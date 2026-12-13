import { z } from "zod";
import { SlugSchema } from "./common";

export const RelationshipSchema = z.object({
  characterId: SlugSchema,
  kind: z.string().describe("Typ vztahu, např. 'rival', 'kamarád', 'nadřízený'"),
  note: z.string(),
});

/**
 * Hlasový profil (Voice Registry) – podle něj modul `audio` namlouvá repliky.
 * Číselné parametry odpovídají nastavení ElevenLabs; mock provider z nich bere tempo.
 */
export const VoiceProfileSchema = z.object({
  voiceId: z.string().nullable().describe("ID hlasu u TTS poskytovatele (ElevenLabs); null = zatím neobsazeno"),
  description: z.string().describe("Slovní popis hlasu pro casting"),
  language: z.string().describe("Jazyk hlasu (ISO 639-1), např. 'cs'"),
  speed: z.number().min(0.7).max(1.2).default(1).describe("Rychlost řeči (1 = normální)"),
  stability: z.number().min(0).max(1).default(0.5).describe("Stabilita: nízká = expresivní, vysoká = vyrovnaný projev"),
  similarityBoost: z.number().min(0).max(1).default(0.75).describe("Věrnost původnímu hlasu"),
  styleExaggeration: z.number().min(0).max(1).default(0).describe("Zesílení stylu/emocí (zvyšuje latenci)"),
  deliveryNotes: z.string().default("").describe("Poznámka k projevu pro režii/casting"),
});
export type VoiceProfile = z.infer<typeof VoiceProfileSchema>;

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
