import type { CommunityBrief } from "../community-events/brief";
import type { Character, TimeOfDay } from "../domain";
import type { LibraryItem } from "../story-library";
import type { EpisodeDraft } from "./draft-schema";

/*
 * Krok 8 – šablonový generátor: scény z komunitních událostí a z katalogu nápadů.
 * Claude dostane totéž v promptu; šablona to musí umět zapracovat sama, aby offline díl
 * (a záloha při výpadku API) taky obsahoval to, co si komunita odhlasovala.
 */

type DraftScene = EpisodeDraft["scenes"][number];
type DraftShot = DraftScene["shots"][number];
type DraftLine = DraftShot["dialogue"][number];

export interface TemplateCast {
  lead: Character;
  second: Character;
  third: Character;
  all: readonly Character[];
  /** Lokace podle ID (nebo náhradní, když ve světě chybí). */
  place: (id: string | null | undefined, fallbackIndex: number) => string;
  nm: (c: Character) => string;
}

const line = (c: Character, text: string, emotion: string, delivery: string): DraftLine => ({ characterId: c.id, text, emotion, delivery });
const ids = (...cs: (Character | null | undefined)[]) => [...new Set(cs.filter((c): c is Character => Boolean(c)).map((c) => c.id))];
function shot(s: Omit<DraftShot, "emotions"> & { emotions?: DraftShot["emotions"] }): DraftShot {
  return { ...s, emotions: s.emotions ?? s.dialogue.map((d) => ({ characterId: d.characterId, emotion: d.emotion })) };
}
/** Kdo může mluvit – postava, nebo náhrada (němá postava jen gestikuluje). */
const voice = (c: Character | undefined, fallback: Character) => (c && c.canSpeak ? c : fallback);

/** Scéna, která zapracuje jednu komunitní událost; vrací i denní dobu pro zařazení do dílu. */
export function communityScene(b: CommunityBrief, x: TemplateCast): { timeOfDay: TimeOfDay; scene: DraftScene } {
  const { lead, second, third, nm } = x;
  const thanks = b.credit === "komunita fanoušků" ? "Díky všem, kdo hlasovali a posílali body!" : `Tohle vymyslel ${b.credit}. Díky!`;
  switch (b.kind) {
    case "detail_vote": {
      if (b.characterId) {
        const star = x.all.find((c) => c.id === b.characterId);
        const speaker = voice(star, lead);
        return {
          timeOfDay: "day",
          scene: {
            locationId: x.place("zimni-stadion", 1),
            timeOfDay: "day",
            summary: `Fanoušci vybrali ${star?.name ?? b.characterId} – dnes je jeho/její den.`,
            shots: [
              shot({
                shotType: "medium",
                durationSec: 7,
                charactersInFrame: ids(star, lead),
                action: `${star ? nm(star) : "Vybraná postava"} dostane od fanoušků hlavní úkol dne a bere ho smrtelně vážně.`,
                dialogue: [
                  line(lead, `Fanoušci rozhodli: dneska to celé vede ${star ? nm(star) : "náš vyvolený"}.`, "překvapení", "s úsměvem"),
                  line(speaker, star?.canSpeak ? "Tak to jo. Na tohle jsem čekal(a) celou sezónu." : "(nadšeně zamává oběma rukama)", "nadšení", "rozhodně"),
                ],
                soundNotes: "Fanfára, potlesk z tribuny.",
                visualNotes: `Polocelek, ${star ? nm(star) : "postava"} v popředí, hrdá póza, ostatní v pozadí.`,
              }),
              shot({
                shotType: "close-up",
                durationSec: 6,
                charactersInFrame: ids(star),
                action: `${star ? nm(star) : "Postava"} předvede přesně to, kvůli čemu ji komunita vybrala.`,
                dialogue: star?.canSpeak ? [line(star, thanks, "radost", "do kamery")] : [],
                emotions: star ? [{ characterId: star.id, emotion: "radost" }] : [],
                soundNotes: "Hudební akcent.",
                visualNotes: "Detail, zpomalený moment úspěchu.",
              }),
            ],
          },
        };
      }
      if (b.locationId) {
        return {
          timeOfDay: "day",
          scene: {
            locationId: x.place(b.locationId, 1),
            timeOfDay: "day",
            summary: `Fanoušci poslali tým na místo, které si vybrali v hlasování: ${b.value}.`,
            shots: [
              shot({
                shotType: "establishing",
                durationSec: 5,
                charactersInFrame: [],
                action: "Úvodní záběr na místo, které vybrala komunita.",
                dialogue: [],
                soundNotes: "Atmosféra místa.",
                visualNotes: "Široký celek, výrazné světlo.",
              }),
              shot({
                shotType: "medium",
                durationSec: 7,
                charactersInFrame: ids(lead, second),
                action: `${nm(lead)} a ${nm(second)} se rozhlížejí, proč je fanoušci poslali právě sem.`,
                dialogue: [line(lead, "Fanoušci chtěli, abychom to vyřešili tady. Tak to tady vyřešíme.", "odhodlání", "pevně"), line(second, thanks, "radost", "do kamery")],
                soundNotes: "Tichý podkres.",
                visualNotes: "Polocelek, prostředí v pozadí dobře čitelné.",
              }),
            ],
          },
        };
      }
      const value = b.value ?? b.title;
      return {
        timeOfDay: "day",
        scene: {
          locationId: x.place("zimni-stadion", 0),
          timeOfDay: "day",
          summary: `Komunita vybrala „${value}“ – a tým to hned použije.`,
          shots: [
            shot({
              shotType: "insert",
              durationSec: 5,
              charactersInFrame: [],
              action: `Na mantinel se věší nový transparent s nápisem „${value}“.`,
              dialogue: [],
              soundNotes: "Šustění plachty, bouchnutí kladívka.",
              visualNotes: `Detail transparentu, nápis „${value}“ velkým čitelným písmem v klubových barvách.`,
            }),
            shot({
              shotType: "medium",
              durationSec: 8,
              charactersInFrame: ids(lead, third),
              action: `${nm(lead)} a ${nm(third)} stojí před transparentem a čtou ho nahlas.`,
              dialogue: [
                line(lead, `„${value}“. To vybrali fanoušci. Teď to musíme dokázat i na ledě.`, "hrdost", "pomalu, slavnostně"),
                line(third, thanks, "radost", "do kamery"),
              ],
              soundNotes: "Hudba se zvedne.",
              visualNotes: "Polocelek, transparent v pozadí ostře.",
            }),
          ],
        },
      };
    }
    case "special_match":
      return {
        timeOfDay: "evening",
        scene: {
          locationId: x.place("zimni-stadion", 0),
          timeOfDay: "evening",
          summary: `Speciální zápas: ${b.title}${b.value ? ` (${b.value})` : ""}.`,
          shots: [
            shot({
              shotType: "wide",
              durationSec: 7,
              charactersInFrame: ids(lead, second, third),
              action: `Tým se chystá na speciální zápas „${b.title}“${b.value ? ` – komunita rozhodla: ${b.value}` : ""}. Tribuna je plná.`,
              dialogue: [],
              soundNotes: "Bubny fanoušků, hlášení stadionového rozhlasu.",
              visualNotes: "Celek přes led, reflektory, transparenty na tribuně.",
            }),
            shot({
              shotType: "medium",
              durationSec: 8,
              charactersInFrame: ids(lead, second),
              action: `${nm(lead)} vede poslední poradu před buly.`,
              dialogue: [
                line(lead, `${b.title}${b.value ? ` – ${b.value}` : ""}. Tohle si přáli fanoušci, tak ať to stojí za to.`, "odhodlání", "důrazně"),
                line(second, thanks, "nadšení", "do kamery"),
              ],
              soundNotes: "Píšťalka rozhodčího.",
              visualNotes: "Polocelek u mantinelu, za nimi plná tribuna.",
            }),
          ],
        },
      };
    case "milestone":
      return {
        timeOfDay: "evening",
        scene: {
          locationId: x.place("satna", 2),
          timeOfDay: "evening",
          summary: `Oslava milníku kasy: ${b.value ?? b.title}.`,
          shots: [
            shot({
              shotType: "wide",
              durationSec: 6,
              charactersInFrame: ids(lead, second, third),
              action: `Šatna slaví: komunita vybojovala milník „${b.value ?? b.title}“. Konfety, dort a dojatý trenér.`,
              dialogue: [],
              soundNotes: "Bouchnutí šampaňského, jásot.",
              visualNotes: "Celek, konfety, teplé světlo.",
            }),
            shot({
              shotType: "medium",
              durationSec: 8,
              charactersInFrame: ids(third, lead),
              action: `${nm(third)} ukazuje tabulku se součtem bodů.`,
              dialogue: [line(third, `${b.value ?? b.title}! Komunita to dokázala.`, "radost", "nadšeně"), line(lead, thanks, "dojetí", "tiše, do kamery")],
              soundNotes: "Slavnostní hudba.",
              visualNotes: "Polocelek, tabulka s čísly v popředí.",
            }),
          ],
        },
      };
    case "challenge": {
      const reward = b.mustMention[0] ?? b.value ?? b.title;
      return {
        timeOfDay: "day",
        scene: {
          locationId: x.place("zimni-stadion", 1),
          timeOfDay: "day",
          summary: `Komunitní výzva „${b.title}“ je splněná – odměna: ${reward}.`,
          shots: [
            shot({
              shotType: "medium",
              durationSec: 7,
              charactersInFrame: ids(second, third),
              action: `${nm(second)} čte na mobilu, že fanoušci splnili výzvu „${b.title}“. Odměna: ${reward}.`,
              dialogue: [line(second, `Fanoušci splnili výzvu! Takže: ${reward}.`, "nadšení", "rychle, nevěřícně"), line(third, thanks, "radost", "do kamery")],
              soundNotes: "Cinknutí notifikace, jásot.",
              visualNotes: "Polocelek, displej mobilu s grafem výzvy.",
            }),
            shot({
              shotType: "wide",
              durationSec: 6,
              charactersInFrame: ids(lead, second, third),
              action: `Odměna se děje před očima celého týmu: ${reward}.`,
              dialogue: [],
              soundNotes: "Vítězná znělka.",
              visualNotes: "Celek, celý tým, radostné pózy.",
            }),
          ],
        },
      };
    }
    case "idea":
      return {
        timeOfDay: "day",
        scene: {
          locationId: x.place("kontejner-klubu", 2),
          timeOfDay: "day",
          summary: `Nápad diváka ${b.credit}: ${b.title}.`,
          shots: [
            shot({
              shotType: "medium",
              durationSec: 8,
              charactersInFrame: ids(lead, third),
              action: `${nm(third)} čte nahlas nápad od diváka: ${b.title}.`,
              dialogue: [line(third, `Divák ${b.credit} navrhuje: ${b.title}.`, "zvědavost", "čte z mobilu"), line(lead, "To je tak šílené, že to může fungovat. Jdeme na to!", "nadšení", "rozhodně")],
              soundNotes: "Hudební akcent nápadu.",
              visualNotes: "Polocelek, mobil s komentářem v popředí.",
            }),
            shot({
              shotType: "wide",
              durationSec: 6,
              charactersInFrame: ids(lead, second, third),
              action: `Tým zkouší nápad „${b.title}“ v praxi – s nečekaným výsledkem.`,
              dialogue: [line(second, thanks, "radost", "do kamery")],
              soundNotes: "Komické zvuky.",
              visualNotes: "Celek, dynamická kamera.",
            }),
          ],
        },
      };
  }
}

/** Scéna z katalogu nápadů (obecná kostra: úvod + reakce postav). */
export function libraryScene(item: LibraryItem, x: TemplateCast, catchphrase: (c: Character) => string): DraftScene {
  const { lead, second, nm } = x;
  return {
    locationId: x.place(item.requires.locations[0], 1),
    timeOfDay: "day",
    summary: `${item.title}: ${item.text}`,
    shots: [
      shot({
        shotType: "wide",
        durationSec: 7,
        charactersInFrame: ids(lead, second),
        action: item.text,
        dialogue: [],
        soundNotes: "Svižná hudba, ruch prostředí.",
        visualNotes: "Celek, postavy v pohybu napříč záběrem.",
      }),
      shot({
        shotType: "medium",
        durationSec: 7,
        charactersInFrame: ids(lead, second),
        action: `${nm(lead)} a ${nm(second)} to řeší po svém.`,
        dialogue: [line(lead, `${item.title}? Tohle se může stát jen nám.`, "humor", "suše"), line(second, catchphrase(second), "optimismus", "s úsměvem")],
        soundNotes: "Lehký hudební motiv.",
        visualNotes: "Polocelek, výrazné reakce.",
      }),
    ],
  };
}
