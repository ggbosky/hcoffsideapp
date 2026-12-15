import type { Character } from "../domain";
import { createRng } from "../shared/random";
import { nextMilestone } from "../world-state";
import type { EpisodeDraft } from "./draft-schema";
import { orderByFreshness, type LibraryDilemma } from "../story-library";
import { communityScene, libraryScene, type TemplateCast } from "./template-community";
import { INTERLUDES, roughSceneSec, type InterludeCast } from "./template-interludes";
import type { GeneratedDraft, LibraryUse, ScriptGenerationInput, ScriptGenerator } from "./types";

type DraftShot = EpisodeDraft["scenes"][number]["shots"][number];
type DraftLine = DraftShot["dialogue"][number];
type NextVote = EpisodeDraft["nextVote"];

/**
 * Zásobník dilemat pro hlasování v šablonovém režimu. V produkci je navrhuje Claude;
 * tady slouží k tomu, aby smyčka hlasování → díl → hlasování fungovala i offline.
 */
type Dilemma = NextVote;
const opt = (
  label: string,
  description: string,
  cost: number,
  fallbackLabel: string,
  fallbackDescription: string,
  fallbackCost = 0,
  extra: Partial<NextVote["options"][number]> = {},
): NextVote["options"][number] => ({
  label,
  description,
  cost,
  treasuryDelta: 0,
  flagsIfFunded: [],
  unlockMilestoneIds: [],
  fallbackLabel,
  fallbackDescription,
  fallbackCost,
  flagsIfFallback: [],
  ...extra,
});

const DILEMMA_POOL: Dilemma[] = [
  {
    question: "Sponzor nabízí peníze, ale chce na dresy obří logo uzenářství. Bereme?",
    context: "Uzenářství Kabelka nabízí příspěvek do kasy výměnou za reklamu přes celá záda.",
    options: [
      opt("Bereme, peníze jsou peníze", "Dresy budou vonět uzeninou, kasa se naplní.", 0, "Bereme i tak", "", 0, {
        treasuryDelta: 80,
        flagsIfFunded: [{ key: "sponzor", value: "uzenarstvi-kabelka" }],
      }),
      opt("Odmítneme a ušijeme vlastní logo", "Návrhář z města udělá klubu nové logo.", 90, "Logo nakreslí Offík fixou", "Levné, originální a trochu rozmazané.", 5),
    ],
  },
  {
    question: "Rolba Božena definitivně stávkuje. Koupit jinou, nebo upravit led ručně?",
    context: "Před důležitým zápasem stará rolba vypustila duši a pan správce jen krčí rameny.",
    options: [
      opt("Koupit novou (použitou) rolbu", "Drahé, ale led bude jako zrcadlo.", 250, "Haluška to spraví drátem", "Rolba pojede, ale jen dozadu.", 10, {
        flagsIfFunded: [{ key: "rolba_bozena_funguje", value: "v důchodu" }],
        unlockMilestoneIds: ["nova-rolba"],
        flagsIfFallback: [{ key: "rolba_bozena_funguje", value: "jen dozadu" }],
      }),
      opt("Celý tým s hadicí a koštětem", "Zadarmo, zato velmi zábavně a s nejistým výsledkem.", 0, "Celý tým s hadicí", "", 0),
    ],
  },
  {
    question: "Na trénink přišel tajemný talent bez minulosti. Přijmout ho do týmu?",
    context: "Neznámý hráč střílí jako profík, ale odmítá říct, odkud přišel.",
    options: [
      opt("Přijmout a koupit mu výstroj", "Tým posílí, ale tajemství může vybuchnout.", 100, "Přijmout ve vypůjčené výstroji", "Hraje v Bohoušových bruslích z roku 1985.", 0),
      opt("Nejdřív zjistit, kdo to je", "Bezpečnější, jenže talent může zmizet ke konkurenci.", 0, "Pátrat na vlastní pěst", "", 0),
    ],
  },
  {
    question: "Uspořádat na stadionu veřejné bruslení s občerstvením, nebo charitativní zápas?",
    context: "Kasa potřebuje vzpruhu a město chce akci na ledě.",
    options: [
      opt("Veřejné bruslení s občerstvením", "Stánky, hudba, půjčovna bruslí – jistý výdělek, hromada práce.", 60, "Bruslení s termoskou", "Bez stánků, jen Bohoušův čaj z termosky.", 0, {
        treasuryDelta: 120,
      }),
      opt("Charitativní zápas s hasiči", "Méně peněz, ale skvělá pověst ve městě.", 20, "Zápas bez rozhodčího", "Píská maskot. Chaos zaručen.", 0, {
        treasuryDelta: 40,
        flagsIfFunded: [{ key: "pratele_hasici", value: "ano" }],
      }),
    ],
  },
  {
    question: "Konkurence pořádá turnaj se startovným. Přihlásit se?",
    context: "Na papíře přátelská akce, ale všichni tuší, že je v tom nějaký háček.",
    options: [
      opt("Přihlásit se a jet autobusem", "Šance na výhru i na ostudu.", 150, "Jet na kolech", "Tým dorazí pozdě a vyčerpaný, ale dorazí.", 10),
      opt("Slušně odmítnout", "Žádné riziko, žádná sláva.", 0, "Odmítnout", "", 0),
    ],
  },
  {
    question: "Maskot dostal nabídku natáčet reklamu. Pustit ho?",
    context: "Televize chce maskota do reklamy na zubní pastu – na celý víkend, kdy se hraje.",
    options: [
      opt("Pustit, ať se proslaví", "Kasa bodne, ale tým bude bez maskota.", 0, "Pustit", "", 0, { treasuryDelta: 70 }),
      opt("Najmout náhradního maskota", "Offík jde točit a na tribuně ho zastoupí najatý profík.", 80, "Maskota dělá Mirek", "Pokladník v kostýmu bobra. Nikdo na to nezapomene.", 0, {
        treasuryDelta: 70,
      }),
    ],
  },
];

/** Dilema z katalogu nápadů (config/story-library.json) → návrh dalšího hlasování. */
function dilemmaToVote(d: LibraryDilemma): Dilemma {
  return {
    question: d.question,
    context: d.context,
    options: d.options.map((o) =>
      opt(o.label, o.description, o.cost, o.fallbackLabel, o.fallbackDescription, Math.min(o.fallbackCost, o.cost), {
        treasuryDelta: o.treasuryDelta,
        unlockMilestoneIds: o.unlockMilestoneIds,
      }),
    ),
  };
}

const METHOD_REACTION = {
  majority: "Komunita mluvila jasně.",
  tie_break: "Byla to remíza jako hrom, ale rozhodnuto je.",
  quorum_default: "Moc lidí nehlasovalo, tak platí výchozí plán.",
} as const;

/** Úvod + výzva vypravěče a pauzy mimo scény (s) – pro odhad délky. */
const NARRATION_SEC = 16;
/** Krátký díl: kratší úvod a výzva vypravěče. */
const SHORT_NARRATION_SEC = 10;
const TIME_ORDER = { morning: 0, day: 1, evening: 2, night: 3 } as const;

/**
 * Offline generátor: deterministicky (podle ID kola) sestaví díl o cílové délce (~8 min):
 * čtyři scény hlavní linky + vedlejší příhody ze zásobníku (template-interludes.ts),
 * podle postav, lokací, stavu kasy a vítězné volby. Slouží k okamžitému lokálnímu testu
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

    const ev = input.evaluation;
    const winner = round.options.find((o) => o.id === ev.winnerOptionId)!;
    const applied = ev.applied;
    const funded = ev.outcome === "funded";
    const cur = world.treasury.currency;
    const balance = world.treasury.balance;
    const delta = applied.effects.treasuryDelta;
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

    const moneyLine = funded
      ? ev.spent > 0
        ? `Zaplatili jsme ${ev.spent} ${cur}.${delta > 0 ? ` Přibylo ${delta}.` : ""} V kase je ${balance}.`
        : `${delta > 0 ? `Do kasy přibylo ${delta} ${cur}.` : "Nestálo nás to ani puk."} V kase je ${balance}.`
      : `Chybělo nám ${ev.shortfall} ${cur}. Musíme improvizovat.`;

    // Krok 8: dilema, zvrat a nouzové řešení z katalogu nápadů (čerstvé, bez opakování motivů).
    const library: LibraryUse[] = [];
    const used = new Set(world.decisionHistory.map((d) => d.question));
    const libDilemma = input.inspiration?.dilemmas.find((d) => !used.has(d.question));
    const freshDilemmas = DILEMMA_POOL.filter((d) => !used.has(d.question));
    const nextVote = libDilemma ? dilemmaToVote(libDilemma) : pick(freshDilemmas.length ? freshDilemmas : DILEMMA_POOL);
    if (libDilemma) library.push({ itemId: libDilemma.id, kind: "dilemma" });
    const twist = input.inspiration?.twists[0] ?? null;
    if (twist) library.push({ itemId: twist.id, kind: "twist" });
    const improv = !funded ? (input.inspiration?.fallbacks[0] ?? null) : null;
    if (improv) library.push({ itemId: improv.id, kind: "fallback" });

    // Krok 9: krátký denní díl – háček, rozhodnutí, (komunita / zvrat) a jasná volba A/B na konci.
    if (input.format?.kind === "daily_short") {
      const tcast: TemplateCast = { lead, second, third, all: active, place: (id, i) => (id && world.locations.some((l) => l.id === id) ? id : loc(i)), nm };
      const maxScenes = input.format.maxScenes ?? 3;
      const target = input.format.targetSec;
      const opening: EpisodeDraft["scenes"][number] = {
        locationId: loc(0),
        timeOfDay: "day",
        summary: `Rychlý start: komunita rozhodla „${winner.label}“${funded ? "" : `, kasa nestačila – nouzově „${applied.label}“`}.`,
        shots: [
          shot({
            shotType: "medium",
            durationSec: 6,
            charactersInFrame: ids(lead, second),
            action: `${nm(lead)} vtrhne do záběru s mobilem v ruce, ${nm(second)} ho sotva stíhá.`,
            dialogue: [
              line(lead, `Je rozhodnuto: ${winner.label}!`, "odhodlání", "rychle, nadšeně, rovnou do věci"),
              line(second, funded ? `Kasa to dala. V kase zbývá ${balance} ${cur}.` : `Chybělo ${ev.shortfall} ${cur}. Jedeme nouzově: ${applied.label}.`, funded ? "radost" : "obava", "svižně"),
            ],
            soundNotes: "Krátká znělka, rychlý rytmus.",
            visualNotes: "Svislý polocelek, postavy blízko u sebe, rychlý nájezd.",
          }),
          shot({
            shotType: "medium",
            durationSec: 5,
            charactersInFrame: ids(third, lead),
            action: `${nm(third)} se přidá a hned řeší, co to znamená v praxi.`,
            dialogue: [
              line(third, funded ? `Takže ${winner.label.toLowerCase()}? To chci vidět na vlastní oči.` : `Nouzovka? ${applied.label}… no, aspoň bude zábava.`, funded ? "nadšení" : "pobavení", "rychle"),
              line(lead, METHOD_REACTION[ev.method], "odhodlání", "pevně"),
            ],
            soundNotes: "Ruch šatny.",
            visualNotes: "Dvojzáběr uprostřed svislého obrazu.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 3,
            charactersInFrame: ids(lead),
            action: `${nm(lead)} mrkne do kamery.`,
            dialogue: [line(lead, catchphrase(lead), "humor", "s typickou intonací postavy")],
            soundNotes: "Hudební akcent.",
            visualNotes: "Detail tváře uprostřed obrazu.",
          }),
        ],
      };
      const middle: EpisodeDraft["scenes"] = [];
      for (const brief of (input.community ?? []).slice(0, Math.max(0, maxScenes - 2))) middle.push(communityScene(brief, tcast).scene);
      const estimateOf = (list: EpisodeDraft["scenes"]) => SHORT_NARRATION_SEC + list.reduce((s, sc) => s + roughSceneSec(sc), 0);
      const cliffhanger: EpisodeDraft["scenes"][number] = {
        locationId: loc(1),
        timeOfDay: "evening",
        summary: `Nové dilema na konci krátkého dílu: ${nextVote.question}`,
        shots: [
          shot({
            shotType: "medium",
            durationSec: 6,
            charactersInFrame: ids(lead, third),
            action: `Přijde zpráva, která všechno mění. ${nextVote.context}`,
            dialogue: [line(lead, nextVote.question, "napětí", "pomalu, důrazně")],
            soundNotes: "Napětí, tikot hodin.",
            visualNotes: "Polocelek, ostré světlo, postavy uprostřed svislého obrazu.",
          }),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(lead, third),
            action: "Postavy ukazují na dvě možnosti – grafika A/B a výzva HLASUJTE.",
            dialogue: [
              line(lead, `A: ${nextVote.options[0]!.label}.`, "napětí", "důrazně"),
              line(third, `B: ${nextVote.options[1]!.label}.`, "nejistota", "rychle"),
              line(second, "Rozhodněte vy! Hlasujte hned, ráno to platí.", "odhodlání", "do kamery, s úsměvem"),
            ],
            soundNotes: "Znělka hlasování.",
            visualNotes: "Na konci karta s volbami A/B uprostřed obrazu.",
          }),
        ],
      };
      // Prostřední scéna se zvratem, když je díl pod spodní hranicí a je na ni místo.
      let twistUsed = false;
      if (middle.length < maxScenes - 2 && estimateOf([opening, ...middle, cliffhanger]) < target * 0.9) {
        twistUsed = true;
        middle.push({
          locationId: loc(2),
          timeOfDay: "day",
          summary: twist ? `Zvrat: ${twist.title}` : `${nm(third)} přináší komplikaci.`,
          shots: [
            shot({
              shotType: "medium",
              durationSec: 8,
              charactersInFrame: ids(third, second),
              action: twist ? twist.text : `${nm(third)} přibíhá s novinkou, která zamíchá kartami.`,
              dialogue: [
                line(third, twist ? `Počkejte… ${twist.title}!` : "Počkejte, tohle musíte slyšet!", "překvapení", "zadýchaně"),
                line(second, improv ? `Tak to vyřešíme po svém: ${improv.title}.` : moneyLine, "odhodlání", "pevně"),
              ],
              soundNotes: "Zvukový akcent zvratu.",
              visualNotes: "Rychlý střih, postavy ve středu obrazu.",
            }),
          ],
        });
      }
      const shortScenes = [opening, ...middle, cliffhanger];
      if (estimateOf(shortScenes) > target * 1.5) shortScenes.splice(1, middle.length);
      const draft: EpisodeDraft = {
        title: applied.label,
        hook: funded ? `Je rozhodnuto: ${winner.label}!` : `Kasa nestačila – a klub musí improvizovat!`,
        logline: `Krátce: ${funded ? `klub uskuteční „${winner.label}“` : `místo „${winner.label}“ přichází „${applied.label}“`} – a hned další volba.`,
        synopsis: `Krátký denní díl. Komunita rozhodla: ${winner.label}. ${funded ? applied.description : `Kasa nestačila, nastalo nouzové řešení „${applied.label}“.`} ${moneyLine} Na konci nové dilema: ${nextVote.context}`,
        scenes: shortScenes,
        continuityNotes: [funded ? `Rozhodnutí „${winner.label}“ bylo uskutečněno.` : `Místo „${winner.label}“ nastalo „${applied.label}“.`, moneyLine],
        worldFlags: [],
        nextVote,
      };
      // Do evidence katalogu jen to, co krátký díl opravdu použil (dilema vždy, zvrat/nouzovka jen ve scéně zvratu).
      return { draft, model: null, usage: null, library: library.filter((l) => l.kind === "dilemma" || (twistUsed && shortScenes.length > 2 && (l.kind === "twist" || l.kind === "fallback"))) };
    }

    const scenes: EpisodeDraft["scenes"] = [
      {
        locationId: loc(0),
        timeOfDay: "morning",
        summary: `Klub se probouzí do dne, kdy se naplní rozhodnutí komunity: „${winner.label}“.`,
        shots: [
          shot({
            shotType: "establishing",
            durationSec: 3,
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
              line(second, METHOD_REACTION[ev.method], "překvapení", "rychle, napůl pro sebe"),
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
          shot({
            shotType: "over-the-shoulder",
            durationSec: 8,
            charactersInFrame: ids(third, lead),
            action: `${nm(third)} přiběhne s hrnkem kávy a čte výsledek přes rameno.`,
            dialogue: [
              line(third, `${winner.label}? To bude den. Kdo to řekne Boženě?`, "překvapení", "rychle, zadýchaně"),
              line(lead, "Nikdo. Božena se to dozví jako poslední, jako vždycky.", "humor", "suše"),
            ],
            soundNotes: "Srknutí kávy, ranní ruch.",
            visualNotes: "Přes rameno hlavní postavy na příchozího, pára z hrnku.",
          }),
        ],
      },
      {
        locationId: loc(1),
        timeOfDay: "day",
        summary: funded
          ? `Rozhodnutí se projevuje naplno: ${applied.description}`
          : `Na „${winner.label}“ nejsou peníze – přichází nouzové řešení: ${applied.label}.`,
        shots: [
          shot({
            shotType: "wide",
            durationSec: 7,
            charactersInFrame: ids(lead, second, third),
            action: funded
              ? `Tým uvádí rozhodnutí do praxe. ${applied.description}`
              : `Improvizace v plném proudu: ${applied.label}. ${applied.description}${improv ? ` Plán nouze ve stylu „${improv.title}“: ${improv.text}` : ""}`,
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
              line(third, moneyLine, funded ? "úleva" : "panika", "věcně, s důrazem na číslo"),
              line(
                lead,
                funded ? "Tak vidíš, věci se hýbou." : `Plán B: ${applied.label}. Co by se mohlo pokazit?`,
                funded ? "povzbuzení" : "nervózní humor",
                "klidně",
              ),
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
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(second, third),
            action: `${nm(second)} si sedne vedle ${nm(third)} a nakoukne do sešitu.`,
            dialogue: [
              line(second, funded ? "Takže to fakt vyšlo. Fanoušci zaplatili a my makáme." : "Takže improvizujeme. Zase. Už v tom máme praxi.", funded ? "radost" : "rezignace", "napůl pro sebe"),
              line(third, funded ? "Vyšlo. A kasa pořád dýchá, to je zázrak." : "Praxi máme. Peníze ne. To je náš klubový styl.", "humor", "suše, s úsměvem"),
            ],
            soundNotes: "Svižná hudba doznívá.",
            visualNotes: "Polocelek, sešit s čísly mezi postavami.",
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
                  ? `Do cíle „${milestone.title}“ fanouškům chybí ještě ${Math.max(0, milestone.threshold! - world.treasury.totalRaised)} ${cur}.`
                  : "Všechny cíle máme splněné. Co teď?",
                "zamyšlení",
                "pomalu",
              ),
              line(second, catchphrase(second), "optimismus", "s úsměvem"),
            ],
            soundNotes: "Tichá večerní atmosféra, cinkání lžiček.",
            visualNotes: "Teplé světlo lampy, kompozice u stolu.",
          }),
          ...(twist
            ? [
                shot({
                  shotType: "medium",
                  durationSec: 8,
                  charactersInFrame: ids(third, lead),
                  action: `Zvrat: ${twist.title}. ${twist.text}`,
                  dialogue: [
                    line(third, `${twist.title}? To nám ještě chybělo.`, "překvapení", "nevěřícně"),
                    line(lead, "Klid. Hlavně klid. Něco vymyslíme.", "odhodlání", "pevně"),
                  ],
                  soundNotes: "Hudební zlom, krátké ticho.",
                  visualNotes: "Polocelek, prudký střih na reakce postav.",
                }),
              ]
            : []),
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
          shot({
            shotType: "close-up",
            durationSec: 8,
            charactersInFrame: ids(second, lead),
            action: `${nm(second)} odloží hrnek a zpříma se podívá na ostatní.`,
            dialogue: [
              line(second, "Ať si říká, co chce. Za námi stojí fanoušci, ne zlatá rolba.", "odhodlání", "pevně, tiše"),
              line(lead, "Tak jim to zítra ukážeme. A pak jim dáme další otázku.", "optimismus", "s úsměvem"),
            ],
            soundNotes: "Hudba se zvedá, cinknutí hrnků.",
            visualNotes: "Detail, teplé světlo lampy na tvářích.",
          }),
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
            visualNotes: "Detail očí, rychlý zoom.",
          }),
          shot({
            shotType: "medium",
            durationSec: 10,
            charactersInFrame: ids(lead, third, second),
            action: "Postavy stojí u tabule a píšou na ni možnosti hlasování.",
            dialogue: [
              line(lead, `Možnost A: ${nextVote.options[0]!.label}.`, "napětí", "důrazně, píše na tabuli"),
              line(third, `Nebo B: ${nextVote.options[1]!.label}.`, "nejistota", "tiše"),
              line(second, "Rozhodnout musí fanoušci. Hlasujte, ať víme, co dál!", "odhodlání", "do kamery, s úsměvem"),
            ],
            soundNotes: "Skřípění křídy, znělka hlasování.",
            visualNotes: "Polocelek u tabule, na konci grafika s možnostmi A/B a výzva HLASUJTE.",
          }),
        ],
      },
    ];

    // Retence: cold open (ochutnávka nejsilnějšího momentu) a u pilotu představení klubu a postav.
    const pilot = episodeNumber === 1 || world.storyLog.length === 0;
    const prefix: EpisodeDraft["scenes"] = [coldOpenScene(), ...(pilot ? pilotScenes() : [])];

    function coldOpenScene(): EpisodeDraft["scenes"][number] {
      const panic = funded ? "Tohle je největší rozhodnutí v historii klubu!" : `Chybí nám ${ev.shortfall} ${cur}! Co teď?!`;
      const shock = twist ? `${twist.title}?! To snad ne!` : antagonist ? `${nm(antagonist)}? Co ten tady dělá?!` : "Klid! Hlavně klid! Něco vymyslíme!";
      return {
        locationId: loc(0),
        timeOfDay: "night",
        summary: "Cold open: ochutnávka toho nejnapínavějšího z dílu – pak střih zpátky na začátek dne.",
        shots: [
          shot({
            shotType: "close-up",
            durationSec: 3,
            charactersInFrame: ids(third),
            action: `${nm(third)} vtrhne do záběru, v ruce papír s čísly.`,
            dialogue: [line(third, panic, funded ? "nadšení" : "panika", "rychle, zadýchaně")],
            soundNotes: "Napětí, prudký úder.",
            visualNotes: "Detail, ruční kamera, ostré noční světlo.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 3,
            charactersInFrame: ids(lead),
            action: `${nm(lead)} ztuhne a otočí se ke dveřím.`,
            dialogue: [line(lead, shock, "šok", "nahlas, nevěřícně")],
            soundNotes: "Komický akcent, ticho.",
            visualNotes: "Rychlý nájezd na tvář, zmrazený obraz.",
          }),
          shot({
            shotType: "insert",
            durationSec: 2,
            charactersInFrame: [],
            action: "Obraz se zastaví a přetočí zpátky. Titulek: O DEN DŘÍV…",
            dialogue: [],
            soundNotes: "Přetáčení, švih.",
            visualNotes: "Zmrazený snímek, titulek přes celý obraz.",
          }),
        ],
      };
    }

    function pilotScenes(): EpisodeDraft["scenes"] {
      const team = active.filter((c) => c.canSpeak && c.role !== "antagonist");
      const firstSentence = (text: string) => (text.split(/(?<=[.!?])\s/)[0] ?? text).replace(/[.!?]$/, "");
      // Každá postava: polocelek s představením + detail s typickou hláškou (střih drží tempo).
      const intro = (c: Character): DraftShot[] => [
        shot({
          shotType: "medium",
          durationSec: 6,
          charactersInFrame: ids(c),
          action: `${nm(c)} se představí přímo do kamery, za zády ruch klubu.`,
          dialogue: [line(c, `${c.name}${c.nickname ? `, říkají mi ${c.nickname}` : ""}. ${firstSentence(c.description)}.`, "humor", "do kamery, sebevědomě")],
          soundNotes: "Podkres znělky, ruch stadionu.",
          visualNotes: "Polocelek, postava uprostřed, jméno a role jako popisek.",
        }),
        ...(c.catchphrases.length
          ? [
              shot({
                shotType: "close-up",
                durationSec: 3,
                charactersInFrame: ids(c),
                action: `${nm(c)} mrkne do kamery.`,
                dialogue: [line(c, c.catchphrases[0]!, "humor", "s typickou intonací postavy")],
                soundNotes: "Krátký hudební akcent.",
                visualNotes: "Detail tváře.",
              }),
            ]
          : []),
      ];
      const shots: DraftShot[] = [
        shot({
          shotType: "wide",
          durationSec: 4,
          charactersInFrame: ids(...team.slice(0, 4)),
          action: `${world.series.title}: rozpadlý stadion, stará rolba a parta nadšenců, která to nevzdává.`,
          dialogue: [line(lead, `Vítejte v ${world.series.title}. Klub bez peněz, ale s fanoušky.`, "odhodlání", "do kamery, hrdě")],
          soundNotes: "Znělka seriálu, potlesk.",
          visualNotes: "Celek celého týmu na ledě, pomalý posun kamery.",
        }),
        ...team.flatMap(intro),
        ...(silent[0]
          ? [
              shot({
                shotType: "insert",
                durationSec: 3,
                charactersInFrame: ids(silent[0]),
                action: `${nm(silent[0])} zamává a předvede piruetu – a hned spadne.`,
                dialogue: [],
                emotions: [{ characterId: silent[0].id, emotion: "nadšení" }],
                soundNotes: "Komický zvuk, pád, smích.",
                visualNotes: "Vložený záběr maskota, výrazné barvy.",
              }),
            ]
          : []),
      ];
      const stadium = world.locations.some((l) => l.id === "zimni-stadion") ? "zimni-stadion" : loc(0);
      const club = world.locations.some((l) => l.id === "kontejner-klubu") ? "kontejner-klubu" : loc(1);
      const stakes: DraftShot[] = [
        ...(antagonist
          ? [
              shot({
                shotType: "over-the-shoulder",
                durationSec: 6,
                charactersInFrame: ids(antagonist, lead),
                action: `Za oknem stojí ${nm(antagonist)} a pozoruje je s úšklebkem.`,
                dialogue: [
                  line(antagonist, `${antagonist.name}. ${firstSentence(antagonist.description)}.`, "povýšenost", "líně, s úšklebkem"),
                  ...(antagonist.catchphrases.length ? [line(antagonist, antagonist.catchphrases[0]!, "škodolibost", "potichu")] : []),
                ],
                soundNotes: "Temný hudební akord.",
                visualNotes: "Přes rameno trenéra na rivala za plotem.",
              }),
            ]
          : []),
        shot({
          shotType: "medium",
          durationSec: 7,
          charactersInFrame: ids(lead, second, third),
          action: "Tým se sesedne kolem mobilu s otevřeným hlasováním.",
          dialogue: [
            line(lead, "A teď to hlavní: o všem, co se v klubu stane, rozhodujete vy. Hlasováním.", "odhodlání", "do kamery, důrazně"),
            line(third, "Každý hlas pomáhá i klubové kase. A ta to fakt potřebuje!", "naléhavost", "rychle"),
          ],
          soundNotes: "Cinknutí notifikace, znělka hlasování.",
          visualNotes: "Polocelek, displej mobilu s hlasováním v popředí.",
        }),
      ];
      return [
        { locationId: stadium, timeOfDay: "morning", summary: `Pilot: seznamte se s klubem ${world.series.title} a jeho lidmi.`, shots },
        { locationId: club, timeOfDay: "morning", summary: "Pilot: o co jde – bohatý rival, prázdná kasa a fanoušci, kteří o všem rozhodují.", shots: stakes },
      ];
    }

    // Vedlejší příhody, dokud odhad délky nedosáhne cíle dílu (~480 s).
    const target = input.format?.targetSec ?? world.series.targetEpisodeLengthSec;
    const by = (id: string, fallback: Character) => active.find((c) => c.id === id && c.canSpeak) ?? fallback;
    const cast: InterludeCast = {
      coach: by("trener-bohous", lead),
      goalie: by("brankar-ivan", second),
      captain: by("kapitanka-dasa", lead),
      treasurer: by("pokladnik-mirek", third),
      manager: by("spravce-haluska", second),
      rival: antagonist ?? null,
      mascot: silent.find((c) => c.id === "maskot-offik") ?? silent[0] ?? null,
    };
    const place = (id: string) => (world.locations.some((l) => l.id === id) ? id : loc(0));
    const ictx = { cast, world, winner, evaluation: ev, milestone, place, nm, catchphrase };
    let estimate = NARRATION_SEC + [...prefix, ...scenes].reduce((s, sc) => s + roughSceneSec(sc), 0);
    const extra: { timeOfDay: keyof typeof TIME_ORDER; scene: EpisodeDraft["scenes"][number] }[] = [];
    const add = (timeOfDay: keyof typeof TIME_ORDER, scene: EpisodeDraft["scenes"][number]) => {
      extra.push({ timeOfDay, scene });
      estimate += roughSceneSec(scene);
    };
    // Krok 8: komunitní události mají přednost před vedlejšími příhodami (musí se do dílu vejít).
    const tcast: TemplateCast = {
      lead,
      second,
      third,
      all: active,
      place: (id, i) => (id && world.locations.some((l) => l.id === id) ? id : loc(i)),
      nm,
    };
    for (const brief of input.community ?? []) {
      const { timeOfDay, scene } = communityScene(brief, tcast);
      add(timeOfDay, scene);
    }
    const sceneIdea = input.inspiration?.scenes[0];
    if (sceneIdea) {
      add("day", libraryScene(sceneIdea, tcast, catchphrase));
      library.push({ itemId: sceneIdea.id, kind: "scene" });
    }
    // Vedlejší příhody: nejdřív ty, které se v posledních dílech neobjevily (střídání místo opakování).
    const usage = world.community?.libraryUsage ?? [];
    const interludes = orderByFreshness(INTERLUDES.map((i) => ({ id: `interlude:${i.id}`, interlude: i })), usage, rng);
    // Cíl, ale nikdy pod povinné minimum (+ rezerva, skutečné namluvení se od odhadu liší).
    const enough = Math.max(target * 0.97, (input.format?.minSec ?? 0) * 1.08);
    for (const { id, interlude } of interludes) {
      if (estimate >= enough) break;
      add(interlude.timeOfDay, interlude.build(ictx));
      library.push({ itemId: id, kind: "interlude" });
    }
    // Řazení podle denní doby: ráno/den po úvodních scénách, večer po poradě, noc před cliffhangerem.
    const ordered = extra.sort((a, b) => TIME_ORDER[a.timeOfDay] - TIME_ORDER[b.timeOfDay]);
    const dayPart = ordered.filter((e) => e.timeOfDay === "morning" || e.timeOfDay === "day").map((e) => e.scene);
    const eveningPart = ordered.filter((e) => e.timeOfDay === "evening").map((e) => e.scene);
    const nightPart = ordered.filter((e) => e.timeOfDay === "night").map((e) => e.scene);
    scenes.splice(2, 0, ...dayPart);
    scenes.splice(scenes.length - 1, 0, ...eveningPart, ...nightPart);
    scenes.unshift(...prefix);

    const draft: EpisodeDraft = {
      title: applied.label,
      hook: pilot
        ? `Malý hokejový klub, prázdná kasa a bohatý rival. A o všem rozhodujete vy.`
        : twist
          ? `${twist.title} – a to je teprve začátek.`
          : funded
            ? `Fanoušci chtěli „${winner.label}“. Teď to klub musí ustát.`
            : `Fanoušci chtěli „${winner.label}“. Kasa řekla ne.`,
      logline: funded
        ? `Klub ${world.series.title} uskuteční rozhodnutí „${winner.label}“ a čelí novému dilematu.`
        : `Komunita chtěla „${winner.label}“, ale kasa nestačila – klub improvizuje.`,
      synopsis: `Komunita rozhodla: ${winner.label}. ${funded ? applied.description : `Na plán nebyly body, a tak nastalo nouzové řešení „${applied.label}“. ${applied.description}`} ${moneyLine} Na konci dílu přichází nová zkouška: ${nextVote.context}`,
      scenes,
      continuityNotes: [funded ? `Rozhodnutí „${winner.label}“ bylo uskutečněno.` : `Místo „${winner.label}“ nastalo „${applied.label}“.`, moneyLine],
      worldFlags: [],
      nextVote,
    };

    return { draft, model: null, usage: null, library };
  }
}
