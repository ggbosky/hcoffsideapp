import type { Character } from "../domain";
import { createRng } from "../shared/random";
import { nextMilestone } from "../world-state";
import type { EpisodeDraft } from "./draft-schema";
import type { GeneratedDraft, ScriptGenerationInput, ScriptGenerator } from "./types";

type DraftShot = EpisodeDraft["scenes"][number]["shots"][number];
type DraftLine = DraftShot["dialogue"][number];
type NextVote = EpisodeDraft["nextVote"];

/**
 * Zásobník dilemat pro hlasování v šablonovém režimu. V produkci je navrhuje Claude;
 * tady slouží k tomu, aby smyčka hlasování → díl → hlasování fungovala i offline.
 */
const DILEMMA_POOL: NextVote[] = [
  {
    question: "Sponzor nabízí peníze, ale chce na dresy obří logo uzenářství. Bereme?",
    context: "Uzenářství Kabelka nabízí příspěvek do kasy výměnou za reklamu přes celá záda.",
    options: [
      { label: "Bereme, peníze jsou peníze", description: "Dresy budou vonět uzeninou, kasa se naplní.", treasuryDelta: 60 },
      { label: "Odmítneme, máme svou hrdost", description: "Klub zůstane bez loga, ale fanoušci ocení styl.", treasuryDelta: -10 },
    ],
  },
  {
    question: "Rolba je zase porouchaná. Opravit ji, nebo zkusit led upravit ručně?",
    context: "Před důležitým zápasem stávkuje stará rolba a pan správce jen krčí rameny.",
    options: [
      { label: "Zaplatit opravu", description: "Drahé, ale led bude jako zrcadlo.", treasuryDelta: -40 },
      { label: "Celý tým s hadicí a koštětem", description: "Zadarmo, zato velmi zábavně a s nejistým výsledkem.", treasuryDelta: 0 },
    ],
  },
  {
    question: "Na trénink přišel tajemný talent bez minulosti. Přijmout ho do týmu?",
    context: "Neznámý hráč střílí jako profík, ale odmítá říct, odkud přišel.",
    options: [
      { label: "Přijmout hned", description: "Tým posílí, ale tajemství může vybuchnout.", treasuryDelta: -15 },
      { label: "Nejdřív zjistit, kdo to je", description: "Bezpečnější, jenže talent může zmizet ke konkurenci.", treasuryDelta: 0 },
    ],
  },
  {
    question: "Uspořádat na stadionu veřejné bruslení se zabijačkou, nebo charitativní zápas?",
    context: "Kasa potřebuje vzpruhu a město chce akci na náměstí i na ledě.",
    options: [
      { label: "Veřejné bruslení s občerstvením", description: "Jistý výdělek, hromada práce.", treasuryDelta: 45 },
      { label: "Charitativní zápas s hasiči", description: "Méně peněz, ale skvělá pověst ve městě.", treasuryDelta: 15 },
    ],
  },
  {
    question: "Konkurence nabízí společný turnaj. Přijmout pozvání?",
    context: "Na papíře přátelská akce, ale všichni tuší, že je v tom nějaký háček.",
    options: [
      { label: "Přijmout a ukázat se", description: "Šance na výhru i na ostudu.", treasuryDelta: 25 },
      { label: "Slušně odmítnout", description: "Žádné riziko, žádná sláva.", treasuryDelta: 0 },
    ],
  },
  {
    question: "Maskot dostal nabídku natáčet reklamu. Pustit ho?",
    context: "Televize chce maskota do reklamy na zubní pastu – na celý víkend, kdy se hraje.",
    options: [
      { label: "Pustit, ať se proslaví", description: "Kasa bodne, ale tým bude bez maskota.", treasuryDelta: 50 },
      { label: "Maskot patří na tribunu", description: "Fanoušci budou rádi, kasa ne.", treasuryDelta: 0 },
    ],
  },
];

const METHOD_REACTION = {
  majority: "Komunita mluvila jasně.",
  tie_break: "Byla to remíza jako hrom, ale rozhodnuto je.",
  fallback_quorum: "Moc lidí nehlasovalo, tak jedeme podle nouzového plánu.",
} as const;

/**
 * Offline generátor: deterministicky (podle ID kola) sestaví čtyřscénový díl
 * z postav, lokací, stavu kasy a vítězné volby. Slouží k okamžitému lokálnímu testu
 * bez API klíče a jako záloha, když volání Claude selže.
 */
export class TemplateScriptGenerator implements ScriptGenerator {
  readonly mode = "template" as const;

  async generate(input: ScriptGenerationInput): Promise<GeneratedDraft> {
    const { world, round, episodeNumber } = input;
    const rng = createRng(`${round.id}:${episodeNumber}`);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(rng() * items.length)] as T;
    const shuffle = <T>(items: readonly T[]): T[] =>
      [...items].map((v) => ({ v, k: rng() })).sort((a, b) => a.k - b.k).map((x) => x.v);

    const active = input.characters.filter((c) => c.status === "active");
    const speakers = shuffle(active.filter((c) => c.canSpeak && c.role !== "antagonist"));
    const silent = active.filter((c) => !c.canSpeak);
    const antagonist = active.find((c) => c.role === "antagonist" && c.canSpeak);
    if (speakers.length === 0) throw new Error("Šablonový generátor potřebuje alespoň jednu mluvící postavu.");
    const lead = speakers[0]!;
    const second = speakers[1] ?? lead;
    const third = speakers[2] ?? second;

    const locations = shuffle(world.locations);
    const loc = (i: number) => locations[i % locations.length]!.id;

    const result = round.result!;
    const winner = round.options.find((o) => o.id === result.winnerOptionId)!;
    const cur = world.treasury.currency;
    const balance = world.treasury.balance;
    const delta = winner.effects.treasuryDelta;
    const milestone = nextMilestone(world);

    /** Jak postavu oslovit v akci: přezdívka, jinak křestní jméno. */
    const nm = (c: Character) => c.nickname ?? c.name.split(" ")[0]!;
    const catchphrase = (c: Character) => (c.catchphrases.length ? pick(c.catchphrases) : "No tak jo.");
    const line = (c: Character, text: string, emotion: string, delivery: string): DraftLine => ({
      characterId: c.id,
      text,
      emotion,
      delivery,
    });
    const shot = (s: Omit<DraftShot, "emotions"> & { emotions?: DraftShot["emotions"] }): DraftShot => ({
      ...s,
      emotions: s.emotions ?? s.dialogue.map((d) => ({ characterId: d.characterId, emotion: d.emotion })),
    });
    const ids = (...cs: Character[]) => [...new Set(cs.map((c) => c.id))];

    const moneyLine =
      delta > 0
        ? `Do kasy přibylo ${delta} ${cur}. Teď máme ${balance}.`
        : delta < 0
          ? `Stálo nás to ${-delta} ${cur}. Zbývá ${balance}.`
          : `Kasa se nehnula. Pořád ${balance} ${cur}.`;

    const used = new Set(world.decisionHistory.map((d) => d.question));
    const freshDilemmas = DILEMMA_POOL.filter((d) => !used.has(d.question));
    const nextVote = pick(freshDilemmas.length ? freshDilemmas : DILEMMA_POOL);

    const scenes: EpisodeDraft["scenes"] = [
      {
        locationId: loc(0),
        timeOfDay: "morning",
        summary: `Klub se probouzí do dne, kdy se naplní rozhodnutí komunity: „${winner.label}“.`,
        shots: [
          shot({
            shotType: "establishing",
            durationSec: 5,
            charactersInFrame: [],
            action: `Ranní záběr na lokaci. Je cítit, že dnes se něco změní.`,
            dialogue: [],
            soundNotes: "Úvodní znělka, ranní ptáci, vzdálené škrábání bruslí.",
            visualNotes: "Široký celek, měkké ranní světlo, pomalý nájezd kamery.",
          }),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(lead, second),
            action: `${nm(lead)} a ${nm(second)} si čtou výsledek hlasování na mobilu.`,
            dialogue: [
              line(lead, `Tak je rozhodnuto: ${winner.label}.`, "odhodlání", "pevně, s krátkou pauzou před výsledkem"),
              line(second, METHOD_REACTION[result.method], "překvapení", "rychle, napůl pro sebe"),
            ],
            soundNotes: "Tichý podkres, cinknutí notifikace.",
            visualNotes: "Dvojzáběr přes rameno na displej, výrazy v popředí.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 4,
            charactersInFrame: ids(lead),
            action: `${nm(lead)} se zhluboka nadechne.`,
            dialogue: [line(lead, catchphrase(lead), "humor", "s typickou intonací postavy")],
            soundNotes: "Krátký hudební akcent.",
            visualNotes: "Detail tváře, lehký úsměv.",
          }),
        ],
      },
      {
        locationId: loc(1),
        timeOfDay: "day",
        summary: `Rozhodnutí se projevuje naplno: ${winner.description}`,
        shots: [
          shot({
            shotType: "wide",
            durationSec: 7,
            charactersInFrame: ids(lead, second, third),
            action: `Tým uvádí rozhodnutí do praxe. ${winner.description}`,
            dialogue: [],
            soundNotes: "Svižná hudba, ruch lidí, bouchání puků o mantinel.",
            visualNotes: "Celek s pohybem postav napříč záběrem, dynamická kamera.",
          }),
          shot({
            shotType: "medium",
            durationSec: 7,
            charactersInFrame: ids(third, lead),
            action: `${nm(third)} počítá na prstech a mračí se do sešitu.`,
            dialogue: [
              line(third, moneyLine, delta >= 0 ? "úleva" : "starost", "věcně, s důrazem na číslo"),
              line(lead, delta >= 0 ? "Tak vidíš, věci se hýbou." : "Peníze nejsou všechno… skoro.", "povzbuzení", "klidně"),
            ],
            soundNotes: "Šustění papíru, cvaknutí kalkulačky.",
            visualNotes: "Polocelek u stolu, sešit s čísly v popředí.",
          }),
          silent[0]
            ? shot({
                shotType: "insert",
                durationSec: 4,
                charactersInFrame: ids(silent[0]),
                action: `${nm(silent[0])} reaguje pantomimou – přehnaně gestikuluje a sklidí potlesk.`,
                dialogue: [],
                emotions: [{ characterId: silent[0].id, emotion: "nadšení" }],
                soundNotes: "Komické zvuky, potlesk.",
                visualNotes: "Vložený záběr, přehnaná póza, výrazné barvy.",
              })
            : shot({
                shotType: "close-up",
                durationSec: 4,
                charactersInFrame: ids(second),
                action: `${nm(second)} se zasněně usměje.`,
                dialogue: [line(second, catchphrase(second), "nadšení", "vesele")],
                soundNotes: "Lehký hudební motiv.",
                visualNotes: "Detail, rozmazané pozadí.",
              }),
        ],
      },
      {
        locationId: loc(2),
        timeOfDay: "evening",
        summary: "Večerní porada: kam dál a co na to konkurence.",
        shots: [
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(lead, second),
            action: "Postavy sedí u stolu nad hrnky čaje.",
            dialogue: [
              line(
                lead,
                milestone
                  ? `Do cíle „${milestone.title}“ nám chybí ${Math.max(0, milestone.threshold - balance)} ${cur}.`
                  : "Všechny cíle máme splněné. Co teď?",
                "zamyšlení",
                "pomalu",
              ),
              line(second, catchphrase(second), "optimismus", "s úsměvem"),
            ],
            soundNotes: "Tichá večerní atmosféra, cinkání lžiček.",
            visualNotes: "Teplé světlo lampy, kompozice u stolu.",
          }),
          ...(antagonist
            ? [
                shot({
                  shotType: "over-the-shoulder",
                  durationSec: 6,
                  charactersInFrame: ids(antagonist, lead),
                  action: `Do dveří vejde ${nm(antagonist)} s úsměvem, který nevěstí nic dobrého.`,
                  dialogue: [
                    line(antagonist, `${winner.label}? Zajímavá volba. Uvidíme, jak dlouho vydržíte.`, "povýšenost", "líně, s úšklebkem"),
                    line(antagonist, catchphrase(antagonist), "škodolibost", "potichu, výhrůžně"),
                  ],
                  soundNotes: "Vrznutí dveří, temný hudební akord.",
                  visualNotes: "Přes rameno hlavní postavy na protivníka ve dveřích, protisvětlo.",
                }),
              ]
            : []),
        ],
      },
      {
        locationId: loc(0),
        timeOfDay: "night",
        summary: `Cliffhanger: ${nextVote.context}`,
        shots: [
          shot({
            shotType: "medium",
            durationSec: 7,
            charactersInFrame: ids(lead, third),
            action: `Přijde nečekaná zpráva. ${nextVote.context}`,
            dialogue: [
              line(lead, nextVote.question, "napětí", "pomalu, důrazně"),
              line(third, "Tohle nemůžeme rozhodnout sami.", "nejistota", "tiše"),
            ],
            soundNotes: "Narůstající napětí, tikot hodin.",
            visualNotes: "Polocelek, ostré stíny, noční modré světlo.",
          }),
          shot({
            shotType: "extreme-close-up",
            durationSec: 4,
            charactersInFrame: ids(lead),
            action: "Kamera najede na oči hlavní postavy. Střih do titulku HLASUJTE!",
            dialogue: [],
            soundNotes: "Úder bubnu, ticho, znělka hlasování.",
            visualNotes: "Detail očí, rychlý zoom, na konci grafika s možnostmi A/B.",
          }),
        ],
      },
    ];

    const draft: EpisodeDraft = {
      title: `${winner.label}`,
      logline: `Klub ${world.series.title} se vyrovnává s rozhodnutím „${winner.label}“ a čelí novému dilematu.`,
      synopsis: `Komunita rozhodla: ${winner.label}. ${winner.description} ${moneyLine} Na konci dílu přichází nová zkouška: ${nextVote.context}`,
      scenes,
      continuityNotes: [`Rozhodnutí „${winner.label}“ bylo uskutečněno.`, moneyLine],
      worldFlags: [],
      nextVote,
    };

    return { draft, model: null, usage: null };
  }
}
