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

/** Výrazy/stavy postavy – každý může mít vlastní obrázek (sprite) ve vizuální knihovně. */
export const ExpressionSchema = z.enum(["neutral", "talking", "surprised", "tired", "happy", "angry", "worried", "sad"]);
export type Expression = z.infer<typeof ExpressionSchema>;

/** Cesta k obrázku ve vizuální knihovně (relativně k VISUAL_ASSETS_DIR, např. "characters/bohous/neutral.png"). */
export const AssetPathSchema = z.string().regex(/^(?!\/)(?!.*\.\.)[\w./-]+\.(png|jpe?g)$/i, "Relativní cesta k PNG/JPG v knihovně (bez ..)");

/** Vizuální profil postavy – podle něj modul `visual` skládá záběry. */
export const VisualProfileSchema = z.object({
  provider: z.string().nullable(),
  referenceImages: z.array(z.string()).describe("Cesty/URL referenčních obrázků (character sheet)"),
  palette: z.array(z.string()).describe("Hex barvy postavy"),
  styleNotes: z.string().describe("Popis vzhledu pro image prompt"),
  expressions: z
    .partialRecord(ExpressionSchema, AssetPathSchema)
    .default({})
    .describe("Obrázek postavy pro každý výraz (průhledné PNG, celá postava). Chybějící → knihovna podle konvence, jinak zástupný obrázek"),
  heightScale: z.number().min(0.3).max(1.5).default(1).describe("Relativní výška postavy na scéně (maskot menší, brankář větší)"),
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
