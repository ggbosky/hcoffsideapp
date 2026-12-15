import { z } from "zod";
import { ShotTypeSchema, TimeOfDaySchema } from "../domain";

/**
 * Schéma "konceptu" dílu – přesně to, co vrací LLM (structured outputs) nebo šablona.
 * Je záměrně jednodušší než finální EpisodeScript: bez ID, číslování a metadat,
 * která doplní `assemble.ts`. ID postav a lokací jsou enumy, takže model nemůže
 * vymyslet neexistující postavu.
 *
 * Pozn.: Structured outputs nepodporují všechna JSON Schema omezení (min/max apod.),
 * proto rozsahy hlídá až `assemble.ts`.
 */
export function buildEpisodeDraftSchema(characterIds: readonly string[], locationIds: readonly string[]) {
  if (characterIds.length === 0) throw new Error("Seriál potřebuje alespoň jednu aktivní postavu.");
  if (locationIds.length === 0) throw new Error("Svět potřebuje alespoň jednu lokaci.");
  const CharacterId = z.enum(characterIds as [string, ...string[]]);
  const LocationId = z.enum(locationIds as [string, ...string[]]);

  const Flag = z.object({ key: z.string().describe("snake_case klíč"), value: z.string() });

  const Dialogue = z.object({
    characterId: CharacterId,
    text: z.string().describe("Replika – krátká, přirozená, max. ~20 slov"),
    emotion: z.string(),
    delivery: z.string().describe("Pokyn pro dabing/TTS: tempo, hlasitost, intonace"),
  });

  const Shot = z.object({
    shotType: ShotTypeSchema,
    durationSec: z.number().describe("Délka záběru v sekundách (typicky 3–12)"),
    charactersInFrame: z.array(CharacterId),
    action: z.string().describe("Co se v záběru fyzicky děje"),
    emotions: z.array(z.object({ characterId: CharacterId, emotion: z.string() })),
    dialogue: z.array(Dialogue),
    soundNotes: z.string().describe("Hudba, ruchy, atmosféra"),
    visualNotes: z.string().describe("Kompozice, kamera, světlo, klíčové pózy – podklad pro generování obrazu"),
  });

  const Scene = z.object({
    locationId: LocationId,
    timeOfDay: TimeOfDaySchema,
    summary: z.string(),
    shots: z.array(Shot),
  });

  return z.object({
    title: z.string(),
    logline: z.string().describe("Jedna věta o čem díl je"),
    hook: z.string().describe("Háček: první věta dílu (max. ~15 slov) – teaser nejsilnějšího momentu, otázka nebo sázka"),
    synopsis: z.string().describe("Shrnutí dílu v 3–5 větách – uloží se do kroniky seriálu"),
    scenes: z.array(Scene),
    continuityNotes: z.array(z.string()).describe("Co se ve světě trvale změnilo / na co navázat"),
    worldFlags: z.array(Flag).describe("Trvalé změny stavu světa (jen důležité)"),
    nextVote: z.object({
      question: z.string().describe("Otázka pro komunitu – cliffhanger na konci dílu"),
      context: z.string(),
      options: z.array(
        z.object({
          label: z.string(),
          description: z.string(),
          cost: z.number().describe("Cena splnění z klubové kasy (0–400); 0 = nic nestojí"),
          treasuryDelta: z.number().describe("Příjem/výdaj navíc při splnění (-100 až +200), obvykle 0"),
          flagsIfFunded: z.array(Flag).describe("Trvalé změny světa při splnění"),
          unlockMilestoneIds: z.array(z.string()).describe("ID milníků „odemykaných rozhodnutím“, které splnění odemkne"),
          fallbackLabel: z.string().describe("Nouzové řešení, když na volbu nebudou v kase body"),
          fallbackDescription: z.string(),
          fallbackCost: z.number().describe("Cena improvizace, nižší než cost"),
          flagsIfFallback: z.array(Flag),
        }),
      ),
    }),
  });
}

export type EpisodeDraftSchema = ReturnType<typeof buildEpisodeDraftSchema>;
export type EpisodeDraft = z.infer<EpisodeDraftSchema>;
