import type { Character, Milestone, RoundEvaluation, TimeOfDay, VoteOption, WorldState } from "../domain";
import type { EpisodeDraft } from "./draft-schema";

/*
 * Vedlejší linky (interludia) pro šablonový generátor – krok 6.
 * Hlavní linka dílu (rozhodnutí komunity → důsledky → cliffhanger) má ~2 minuty; aby offline díl
 * dosáhl cílové délky (~8 min), vloží generátor mezi hlavní scény vedlejší příhody z tohoto zásobníku.
 * Každá příhoda má 3–5 záběrů, střídá úhly kamery a postavy a repliky drží do ~7 s (ping-pong dialog).
 */

type DraftScene = EpisodeDraft["scenes"][number];
type DraftShot = DraftScene["shots"][number];
type DraftLine = DraftShot["dialogue"][number];

export interface InterludeCast {
  coach: Character;
  goalie: Character;
  captain: Character;
  treasurer: Character;
  manager: Character;
  rival: Character | null;
  mascot: Character | null;
}

export interface InterludeContext {
  cast: InterludeCast;
  world: WorldState;
  winner: VoteOption;
  evaluation: RoundEvaluation;
  milestone: Milestone | null;
  /** Lokace podle ID (nebo náhradní, když ve světě chybí). */
  place: (id: string) => string;
  nm: (c: Character) => string;
  catchphrase: (c: Character) => string;
}

export interface Interlude {
  id: string;
  timeOfDay: TimeOfDay;
  build: (x: InterludeContext) => DraftScene;
}

const line = (c: Character, text: string, emotion: string, delivery: string): DraftLine => ({ characterId: c.id, text, emotion, delivery });
const ids = (...cs: (Character | null)[]) => [...new Set(cs.filter((c): c is Character => c !== null).map((c) => c.id))];
function shot(s: Omit<DraftShot, "emotions"> & { emotions?: DraftShot["emotions"] }): DraftShot {
  return { ...s, emotions: s.emotions ?? s.dialogue.map((d) => ({ characterId: d.characterId, emotion: d.emotion })) };
}
const mascotShot = (x: InterludeContext, action: string, visual: string): DraftShot[] =>
  x.cast.mascot
    ? [
        shot({
          shotType: "insert",
          durationSec: 4,
          charactersInFrame: ids(x.cast.mascot),
          action: `${x.nm(x.cast.mascot)} ${action}`,
          dialogue: [],
          emotions: [{ characterId: x.cast.mascot.id, emotion: "nadšení" }],
          soundNotes: "Komický zvukový efekt, smích.",
          visualNotes: visual,
        }),
      ]
    : [];

export const INTERLUDES: Interlude[] = [
  {
    id: "tactics-board",
    timeOfDay: "morning",
    build: (x) => {
      const { coach, goalie, captain } = x.cast;
      return {
        locationId: x.place("satna"),
        timeOfDay: "morning",
        summary: `${x.nm(coach)} vysvětluje novou taktiku na magnetické tabuli – a nikdo jí nerozumí.`,
        shots: [
          shot({
            shotType: "wide",
            durationSec: 4,
            charactersInFrame: ids(coach, goalie, captain),
            action: `Šatna, hráči sedí na lavičkách. ${x.nm(coach)} táhne na kolečkách obří magnetickou tabuli.`,
            dialogue: [],
            soundNotes: "Vrzání koleček, šustění výstroje.",
            visualNotes: "Celek šatny, tabule uprostřed, ranní světlo z okénka.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(coach, goalie),
            action: `${x.nm(coach)} rozmístí magnety a nakreslí šipku přes celou tabuli.`,
            dialogue: [
              line(coach, "Tohle je naše nová taktika. Říkám jí Rychlá rolba.", "nadšení", "hrdě, jako by odhaloval vynález"),
              line(goalie, "Trenére, proč je brankář nakreslený na střídačce?", "překvapení", "nejistě, s prstem nahoře"),
            ],
            soundNotes: "Cvaknutí magnetu, skřípění fixy.",
            visualNotes: "Polocelek přes tabuli, šipky a kroužky fixou.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 6,
            charactersInFrame: ids(coach),
            action: `${x.nm(coach)} se zarazí a dlouze zírá na tabuli.`,
            dialogue: [line(coach, "To je záměr. Soupeř tě tam nebude čekat.", "humor", "vážně, s kamennou tváří")],
            soundNotes: "Krátké ticho, kapka z kohoutku.",
            visualNotes: "Detail tváře, přimhouřené oči.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 9,
            charactersInFrame: ids(captain, coach),
            action: `${x.nm(captain)} vstane, otočí dva magnety a tabule najednou dává smysl.`,
            dialogue: [
              line(captain, "Takže brankář do brány a my ostatní bruslíme. Revoluce.", "humor", "suše, s úsměvem"),
              line(coach, x.catchphrase(coach), "spokojenost", "rozšafně"),
            ],
            soundNotes: "Smích týmu, potlesk.",
            visualNotes: "Přes rameno trenéra na kapitánku u tabule.",
          }),
          ...mascotShot(x, "si potají vezme fixu a domaluje na tabuli obrovského bobra.", "Vložený detail tabule s kresbou bobra."),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(goalie, captain),
            action: `${x.nm(goalie)} si fotí tabuli mobilem, ${x.nm(captain)} mu bere mobil z ruky.`,
            dialogue: [
              line(goalie, "Pošlu to do skupiny. Ať to fanoušci vysvětlí nám, oni tomu rozumí líp.", "nadšení", "vesele"),
              line(captain, "Fanoušci rozhodují o klubu, ne o tom, kde stojí brankář.", "humor", "káravě, s úsměvem"),
            ],
            soundNotes: "Cvaknutí fotoaparátu, smích.",
            visualNotes: "Polocelek, mobil v popředí, tabule rozmazaná v pozadí.",
          }),
        ],
      };
    },
  },
  {
    id: "zamboni-repair",
    timeOfDay: "day",
    build: (x) => {
      const { manager, treasurer } = x.cast;
      return {
        locationId: x.place("zimni-stadion"),
        timeOfDay: "day",
        summary: `${x.nm(manager)} opravuje rolbu Boženu, ${x.nm(treasurer)} počítá, kolik to bude stát.`,
        shots: [
          shot({
            shotType: "establishing",
            durationSec: 4,
            charactersInFrame: [],
            action: "Prázdný led, uprostřed stojí stará rolba a z motoru se kouří.",
            dialogue: [],
            soundNotes: "Prskání motoru, hučení chlazení.",
            visualNotes: "Široký celek haly, obláček kouře nad rolbou.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(manager, treasurer),
            action: `${x.nm(manager)} leží pod rolbou, venku mu trčí jen boty. ${x.nm(treasurer)} drží baterku.`,
            dialogue: [
              line(manager, x.catchphrase(manager), "rezignace", "zpod rolby, tlumeně"),
              line(treasurer, "Kolik bude stát náhradní díl? Jen orientačně, ať se připravím.", "obavy", "nervózně"),
            ],
            soundNotes: "Klepání klíče o kov.",
            visualNotes: "Polocelek u rolby, baterka svítí pod podvozek.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 6,
            charactersInFrame: ids(manager),
            action: `${x.nm(manager)} vyjede zpod rolby se smotkem drátu.`,
            dialogue: [line(manager, "Díl nepotřebuju. Mám drát a dobrou náladu.", "humor", "spokojeně, s mrknutím")],
            soundNotes: "Cinknutí drátu.",
            visualNotes: "Detail umaštěné tváře a drátu v ruce.",
          }),
          shot({
            shotType: "wide",
            durationSec: 8,
            charactersInFrame: ids(manager, treasurer),
            action: "Rolba naskočí, rozjede se – ale jen dozadu – a vyjede s oběma z haly.",
            dialogue: [line(treasurer, "Aspoň jede. Směr budeme řešit v příštím rozpočtu!", "panika", "křičí, drží se zábradlí")],
            soundNotes: "Motor naskočí, klakson, cvrlikání bruslí.",
            visualNotes: "Celek, rolba couvá přes celý led, postavy se drží.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 9,
            charactersInFrame: ids(treasurer, manager),
            action: `Rolba konečně zastaví u mantinelu. ${x.nm(treasurer)} si zapisuje do sešitu.`,
            dialogue: [
              line(treasurer, "Zapíšu: oprava rolby, jeden drát, dobrá nálada zdarma.", "úleva", "zadýchaně, ale spokojeně"),
              line(manager, "A připiš tam, že dozadu se taky dá upravovat led. Jen pomaleji.", "humor", "rozvážně"),
            ],
            soundNotes: "Dojíždějící motor, cinknutí.",
            visualNotes: "Přes rameno správce na pokladníka se sešitem.",
          }),
        ],
      };
    },
  },
  {
    id: "mascot-kids-day",
    timeOfDay: "day",
    build: (x) => {
      const { captain, treasurer, coach } = x.cast;
      return {
        locationId: x.place("zimni-stadion"),
        timeOfDay: "day",
        summary: "Dětský den na ledě: maskot učí děti bruslit a klub sbírá nové fanoušky.",
        shots: [
          shot({
            shotType: "wide",
            durationSec: 4,
            charactersInFrame: ids(captain, x.cast.mascot),
            action: "Na led vbíhají děti v přilbách, za nimi kapitánka s píšťalkou.",
            dialogue: [],
            soundNotes: "Dětský smích, píšťalka, veselá hudba.",
            visualNotes: "Celek, barevné kužely na ledě.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(captain, treasurer),
            action: `${x.nm(captain)} rozdává hokejky, ${x.nm(treasurer)} rozdává přihlášky do fanklubu.`,
            dialogue: [
              line(captain, "Kdo dojede ke kuželu, dostane samolepku s naším logem!", "nadšení", "hlasitě, energicky"),
              line(treasurer, "A kdo přivede rodiče, dostane dvě. Rodiče totiž hlasují.", "škodolibost", "spiklenecky šeptem"),
            ],
            soundNotes: "Šum dětí, cvakání bruslí.",
            visualNotes: "Polocelek u mantinelu, krabice se samolepkami.",
          }),
          ...mascotShot(x, "předvádí piruetu, uklouzne a sjede po zádech až do brány. Děti jásají.", "Vložený záběr, zpomalená pirueta a pád do brány."),
          shot({
            shotType: "close-up",
            durationSec: 6,
            charactersInFrame: ids(coach),
            action: `${x.nm(coach)} stojí u střídačky a dojatě si utírá slzu.`,
            dialogue: [line(coach, "Takhle jsem kdysi začínal. Jen bez helmy a s rozumem.", "dojetí", "tiše, nostalgicky")],
            soundNotes: "Jemný klavírní motiv.",
            visualNotes: "Detail, protisvětlo, odlesky ledu.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 7,
            charactersInFrame: ids(captain, coach),
            action: `${x.nm(captain)} podá trenérovi kapesník.`,
            dialogue: [line(captain, "Trenére, tohle byl nejlepší nábor za deset let.", "radost", "vřele")],
            soundNotes: "Potlesk rodičů.",
            visualNotes: "Přes rameno trenéra, děti v pozadí.",
          }),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(treasurer, captain),
            action: `${x.nm(treasurer)} drží plnou krabici přihlášek.`,
            dialogue: [
              line(treasurer, "Třicet nových přihlášek! A jedna od babičky, která chce hrát v útoku.", "nadšení", "rozradostněně"),
              line(captain, "Babičky v útoku nám chyběly. Napiš ji na zítřejší trénink.", "humor", "vážně, s jiskrou v oku"),
            ],
            soundNotes: "Šustění papírů, dětský smích.",
            visualNotes: "Polocelek, krabice přetéká přihláškami.",
          }),
        ],
      };
    },
  },
  {
    id: "pub-fans",
    timeOfDay: "evening",
    build: (x) => {
      const { treasurer, coach, captain } = x.cast;
      return {
        locationId: x.place("hospoda-modra-cara"),
        timeOfDay: "evening",
        summary: "V hospodě se čtou komentáře fanoušků k poslednímu hlasování.",
        shots: [
          shot({
            shotType: "establishing",
            durationSec: 4,
            charactersInFrame: [],
            action: "Hospoda U Modré čáry, na stěně staré dresy a televize s hokejem.",
            dialogue: [],
            soundNotes: "Cinkání sklenic, šum hostů, přenos v televizi.",
            visualNotes: "Celek lokálu, teplé žluté světlo.",
          }),
          shot({
            shotType: "medium",
            durationSec: 10,
            charactersInFrame: ids(treasurer, coach),
            action: `${x.nm(treasurer)} čte z mobilu komentáře, ${x.nm(coach)} poslouchá nad limonádou.`,
            dialogue: [
              line(treasurer, `Fanoušek z Horní Lhoty píše: „${x.winner.label}? Konečně rozumný nápad!“`, "nadšení", "čte nahlas, s důrazem"),
              line(coach, "Rozumný nápad. Tak to se nám ještě nestalo.", "překvapení", "užasle"),
            ],
            soundNotes: "Pípnutí notifikací.",
            visualNotes: "Polocelek u stolu, displej mobilu svítí do tváře.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 7,
            charactersInFrame: ids(treasurer),
            action: `${x.nm(treasurer)} roluje dál a zbledne.`,
            dialogue: [line(treasurer, "Další píše, že příště chce hlasovat i o barvě trenérových ponožek.", "humor", "pobaveně, potlačuje smích")],
            soundNotes: "Krátký hudební akcent.",
            visualNotes: "Detail, mobil v popředí.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 9,
            charactersInFrame: ids(captain, coach),
            action: `${x.nm(captain)} si přisedne a ukáže na mobil.`,
            dialogue: [
              line(captain, "Lidi to baví. Každý hlas, like a sdílení plní kasu.", "optimismus", "věcně, s úsměvem"),
              line(coach, "Tak ať sdílejí. Ponožky si nechám, ty jsou nehlasovatelné.", "humor", "vzdorovitě"),
            ],
            soundNotes: "Smích u vedlejšího stolu.",
            visualNotes: "Přes rameno trenéra na kapitánku, televize v pozadí.",
          }),
          shot({
            shotType: "wide",
            durationSec: 8,
            charactersInFrame: ids(treasurer, coach, captain),
            action: "Hosté u vedlejšího stolu zvednou mobily a začnou sdílet video klubu.",
            dialogue: [
              line(treasurer, "Sdílí nás celá hospoda. Kasa právě cinkla, slyšeli jste to?", "radost", "nadšeně"),
              line(captain, "To byla sklenice, Mirku. Ale chápu, co myslíš.", "humor", "suše"),
            ],
            soundNotes: "Cinknutí sklenice, šum hostů.",
            visualNotes: "Celek lokálu, displeje mobilů svítí.",
          }),
        ],
      };
    },
  },
  {
    id: "office-accounts",
    timeOfDay: "day",
    build: (x) => {
      const { treasurer, captain } = x.cast;
      const cur = x.world.treasury.currency;
      const m = x.milestone;
      const missing = m?.threshold != null ? Math.max(0, m.threshold - x.world.treasury.totalRaised) : null;
      return {
        locationId: x.place("kontejner-klubu"),
        timeOfDay: "day",
        summary: "Kancelář v kontejneru: účtenky, kasa a cesta k dalšímu cíli.",
        shots: [
          shot({
            shotType: "wide",
            durationSec: 4,
            charactersInFrame: ids(treasurer, captain),
            action: "Stísněný kontejner plný šanonů, na stole hromada účtenek.",
            dialogue: [],
            soundNotes: "Bzučení zářivky, déšť na plechové střeše.",
            visualNotes: "Celek kontejneru, šanony až do stropu.",
          }),
          shot({
            shotType: "medium",
            durationSec: 10,
            charactersInFrame: ids(treasurer, captain),
            action: `${x.nm(treasurer)} třídí účtenky do krabic od bot.`,
            dialogue: [
              line(treasurer, `V kase je ${x.world.treasury.balance} ${cur}. ${x.catchphrase(treasurer)}`, "soustředění", "věcně, ťuká do kalkulačky"),
              line(captain, "A kolik nám chybí do dalšího cíle?", "zvědavost", "nedočkavě"),
            ],
            soundNotes: "Cvakání kalkulačky.",
            visualNotes: "Polocelek u stolu, krabice s nápisy Led, Dresy, Nepředvídané.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 7,
            charactersInFrame: ids(treasurer),
            action: `${x.nm(treasurer)} ukáže na graf nakreslený fixou na kartonu.`,
            dialogue: [
              line(
                treasurer,
                m && missing !== null ? `Do cíle „${m.title}“ zbývá ${missing} ${cur}. Fanoušci to zvládnou.` : "Všechny cíle máme splněné. Teď už jen nezkrachovat.",
                "odhodlání",
                "pevně",
              ),
            ],
            soundNotes: "Hudební motiv naděje.",
            visualNotes: "Detail grafu na kartonu, šipka nahoru.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 8,
            charactersInFrame: ids(captain, treasurer),
            action: `${x.nm(captain)} zvedne krabici Nepředvídané a vysype z ní knoflík.`,
            dialogue: [
              line(captain, "V krabici na nepředvídané výdaje máme jeden knoflík.", "humor", "suše"),
              line(treasurer, "To je rezerva. Knoflíky se vždycky hodí.", "vážnost", "naprosto vážně"),
            ],
            soundNotes: "Cinknutí knoflíku o stůl.",
            visualNotes: "Přes rameno pokladníka, knoflík ve světle lampy.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(captain, treasurer),
            action: `${x.nm(captain)} otevře notebook s výsledky hlasování.`,
            dialogue: [
              line(captain, "Každý like a komentář od fanoušků jde do kasy. Je to vidět i tady v grafu.", "optimismus", "povzbudivě"),
              line(treasurer, "Graf roste. Poprvé v historii neroste jen hromada účtenek.", "dojetí", "s pohnutím"),
            ],
            soundNotes: "Klapání klávesnice, déšť.",
            visualNotes: "Polocelek, notebook osvětluje tváře.",
          }),
        ],
      };
    },
  },
  {
    id: "goalie-training",
    timeOfDay: "morning",
    build: (x) => {
      const { goalie, captain, coach } = x.cast;
      return {
        locationId: x.place("zimni-stadion"),
        timeOfDay: "morning",
        summary: `Ranní brankářský trénink: ${x.nm(goalie)} proti stovce puků.`,
        shots: [
          shot({
            shotType: "wide",
            durationSec: 4,
            charactersInFrame: ids(goalie, captain),
            action: `${x.nm(captain)} vysype z kbelíku hromadu puků před modrou čáru.`,
            dialogue: [],
            soundNotes: "Rachot puků o led.",
            visualNotes: "Celek, brankář v bráně, ranní mlha nad ledem.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(captain, goalie),
            action: `${x.nm(captain)} napřahuje, ${x.nm(goalie)} se krčí v bráně.`,
            dialogue: [
              line(captain, "Sto puků, sto zákroků. Připraven?", "odhodlání", "rázně"),
              line(goalie, x.catchphrase(goalie), "soustředění", "klidně, filozoficky"),
            ],
            soundNotes: "Svist hokejky, rána do betonů.",
            visualNotes: "Polocelek z boku, puky létají.",
          }),
          shot({
            shotType: "extreme-close-up",
            durationSec: 5,
            charactersInFrame: ids(goalie),
            action: `${x.nm(goalie)} chytí puk lapačkou a zakoulí očima.`,
            dialogue: [line(goalie, "Devadesát devět. Poslední mi neříkej, nechci to vědět.", "napětí", "šeptem")],
            soundNotes: "Tlukot srdce, ticho.",
            visualNotes: "Velký detail očí za maskou.",
          }),
          shot({
            shotType: "wide",
            durationSec: 8,
            charactersInFrame: ids(goalie, captain, coach),
            action: `Poslední puk se odrazí od tyčky, od trenérovy helmy a skončí v kbelíku.`,
            dialogue: [line(coach, "Gól to nebyl. Ale bolelo to jako gól.", "humor", "drží se za helmu")],
            soundNotes: "Zvonění tyčky, bum, cinknutí kbelíku.",
            visualNotes: "Celek, trajektorie puku jako kulečník.",
          }),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(goalie, captain),
            action: `${x.nm(goalie)} si sundá masku a sedne si na brankovou čáru.`,
            dialogue: [
              line(goalie, "Sto puků. Teď už vím, jak se cítí mantinel.", "únava", "vyčerpaně"),
              line(captain, "Zítra dvě stě. Prý rosteš pod tlakem.", "škodolibost", "vesele"),
            ],
            soundNotes: "Funění, vzdálené ťukání puku.",
            visualNotes: "Polocelek, pára od úst, ranní světlo.",
          }),
        ],
      };
    },
  },
  {
    id: "rival-arena",
    timeOfDay: "day",
    build: (x) => {
      const { coach, captain } = x.cast;
      const rival = x.cast.rival;
      return {
        locationId: x.place("stadion-zlaty-puk"),
        timeOfDay: "day",
        summary: "Výzvědy v luxusní aréně konkurence.",
        shots: [
          shot({
            shotType: "establishing",
            durationSec: 4,
            charactersInFrame: [],
            action: "Lesklá aréna se zlatými sedačkami a obří obrazovkou.",
            dialogue: [],
            soundNotes: "Ozvěna, hučení klimatizace, vzdálená fanfára.",
            visualNotes: "Široký celek, chladné modré světlo, všechno se leskne.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(coach, captain),
            action: "Trenér a kapitánka se plíží za sedačkami v slunečních brýlích.",
            dialogue: [
              line(coach, "Nenápadně. Jsme jen dva obyčejní fanoušci zlata.", "napětí", "šeptem"),
              line(captain, "Trenére, máte na sobě dres s naším logem.", "humor", "suše, šeptem"),
            ],
            soundNotes: "Kroky na koberci, napínavá hudba.",
            visualNotes: "Polocelek za sedačkami, brýle se lesknou.",
          }),
          ...(rival
            ? [
                shot({
                  shotType: "over-the-shoulder",
                  durationSec: 9,
                  charactersInFrame: ids(rival, coach),
                  action: `Za nimi se objeví ${x.nm(rival)} s kávou ze zlatého hrnku.`,
                  dialogue: [
                    line(rival, "Výlet do lepšího světa? Tady i rolba má klimatizaci.", "povýšenost", "líně, s úšklebkem"),
                    line(coach, "My máme Boženu. Ta má charakter.", "vzdor", "hrdě"),
                  ],
                  soundNotes: "Temný akord, srknutí kávy.",
                  visualNotes: "Přes rameno trenéra na rivala, protisvětlo.",
                }),
                shot({
                  shotType: "close-up",
                  durationSec: 6,
                  charactersInFrame: ids(rival),
                  action: `${x.nm(rival)} se nakloní blíž.`,
                  dialogue: [line(rival, x.catchphrase(rival), "výhrůžka", "potichu, výhrůžně")],
                  soundNotes: "Ticho, tikot hodin.",
                  visualNotes: "Detail, zlatý hrnek odráží světlo.",
                }),
              ]
            : [
                shot({
                  shotType: "close-up",
                  durationSec: 6,
                  charactersInFrame: ids(captain),
                  action: `${x.nm(captain)} si fotí obří obrazovku.`,
                  dialogue: [line(captain, "Jednou budeme mít taky obrazovku. Aspoň tablet.", "odhodlání", "tiše, s úsměvem")],
                  soundNotes: "Cvaknutí fotoaparátu.",
                  visualNotes: "Detail, obrazovka v odrazu brýlí.",
                }),
              ]),
          shot({
            shotType: "wide",
            durationSec: 8,
            charactersInFrame: ids(coach, captain),
            action: "Trenér a kapitánka spěchají k východu kolem zlaté sochy hokejisty.",
            dialogue: [
              line(captain, "Mají zlatou sochu. My máme Boženu a knoflík v rezervě.", "humor", "šeptem, cestou"),
              line(coach, "Socha nebruslí. Božena aspoň couvá.", "vzdor", "hrdě"),
            ],
            soundNotes: "Rychlé kroky, ozvěna.",
            visualNotes: "Celek, zlatá socha v popředí, postavy malé v pozadí.",
          }),
        ],
      };
    },
  },
  {
    id: "radio-interview",
    timeOfDay: "evening",
    build: (x) => {
      const { coach, captain, treasurer } = x.cast;
      return {
        locationId: x.place("kontejner-klubu"),
        timeOfDay: "evening",
        summary: "Místní rádio dělá s klubem živý rozhovor po telefonu.",
        shots: [
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(coach, captain),
            action: `${x.nm(coach)} drží telefon na hlasitý odposlech, ${x.nm(captain)} mu podstrkuje tahák.`,
            dialogue: [
              line(coach, "Dobrý večer, Rádio Dolní Lhota! Tady trenér, hrdý a nervózní.", "nervozita", "příliš hlasitě do telefonu"),
              line(captain, "Řekněte jim o hlasování. A neřvěte, slyší vás i bez telefonu.", "humor", "šeptem, naléhavě"),
            ],
            soundNotes: "Šum telefonu, znělka rádia.",
            visualNotes: "Polocelek, kabel telefonu namotaný na ruce.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 7,
            charactersInFrame: ids(coach),
            action: `${x.nm(coach)} čte z taháku a ztrácí řádek.`,
            dialogue: [line(coach, `O dalším osudu klubu rozhodujete vy. Hlasujte, sdílejte a přiveďte babičku.`, "odhodlání", "slavnostně")],
            soundNotes: "Slavnostní fanfára z rádia.",
            visualNotes: "Detail, tahák v ruce se třese.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 8,
            charactersInFrame: ids(treasurer, coach),
            action: `${x.nm(treasurer)} ukazuje na papír s číslem účtu.`,
            dialogue: [
              line(treasurer, "A řekněte, že přijímáme i puky. Ty nové, ne ty z kbelíku.", "obavy", "šeptem"),
              line(coach, "A puky! Ty nové. Ty z kbelíku si nechte.", "humor", "opakuje do telefonu")],
            soundNotes: "Smích moderátora v telefonu.",
            visualNotes: "Přes rameno pokladníka na trenéra.",
          }),
          ...mascotShot(x, "tancuje u telefonu na znělku rádia, až shodí šanony.", "Vložený záběr, šanony padají jako domino."),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(coach, captain),
            action: `${x.nm(coach)} položí telefon a otře si čelo.`,
            dialogue: [
              line(coach, "Myslím, že to šlo skvěle. Jen nevím, proč se moderátor tolik smál.", "nejistota", "zadýchaně"),
              line(captain, "Protože jste mu třikrát řekl mami. Ale hlasování jste vysvětlil.", "humor", "laskavě"),
            ],
            soundNotes: "Tón zavěšení, ticho.",
            visualNotes: "Polocelek, tahák zmačkaný na stole.",
          }),
        ],
      };
    },
  },
  {
    id: "night-watch",
    timeOfDay: "night",
    build: (x) => {
      const { manager, goalie } = x.cast;
      return {
        locationId: x.place("zimni-stadion"),
        timeOfDay: "night",
        summary: "Noční hlídka na stadionu: podezřelé zvuky v hale.",
        shots: [
          shot({
            shotType: "wide",
            durationSec: 5,
            charactersInFrame: ids(manager, goalie),
            action: "Tmavá hala, jen dva kužely baterek kloužou po ledě.",
            dialogue: [],
            soundNotes: "Kapání, vrzání, vzdálené ťukání.",
            visualNotes: "Celek, modré noční světlo, dlouhé stíny.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(manager, goalie),
            action: `${x.nm(manager)} a ${x.nm(goalie)} jdou přikrčeně podél mantinelu.`,
            dialogue: [
              line(manager, "Slyšíš to? Někdo je u rolby.", "strach", "šeptem"),
              line(goalie, "Jestli je to zloděj, nech ho mně. Já chytím všechno.", "odhodlání", "šeptem, sebevědomě"),
            ],
            soundNotes: "Ťukání zesiluje.",
            visualNotes: "Polocelek, baterky svítí do kamery.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 6,
            charactersInFrame: ids(goalie),
            action: `${x.nm(goalie)} posvítí za rolbu a vyjekne.`,
            dialogue: [line(goalie, "Aaa! Oči! Obrovské chlupaté oči!", "panika", "vyjekne")],
            soundNotes: "Výkřik, úder bubnu.",
            visualNotes: "Detail, baterka v roztřesené ruce.",
          }),
          ...mascotShot(x, "vykoukne zpoza rolby s mopem a kýblem – po nocích tajně leští led.", "Vložený záběr, maskot s mopem, zářivě čistý led."),
          shot({
            shotType: "medium",
            durationSec: 7,
            charactersInFrame: ids(manager, goalie, x.cast.mascot),
            action: "Oba si oddechnou a sednou si na mantinel.",
            dialogue: [line(manager, "Tak proto byl ráno led jako zrcadlo. A já to přičítal Boženě.", "úleva", "dojatě")],
            soundNotes: "Klidná hudba, cvrčci.",
            visualNotes: "Polocelek, tři postavy na mantinelu.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 7,
            charactersInFrame: ids(goalie),
            action: `${x.nm(goalie)} vezme mop a podá ho správci.`,
            dialogue: [
              line(goalie, "Zítra tě vystřídám. Brankář umí i zametat, aspoň před vlastní bránou.", "odhodlání", "klidně"),
            ],
            soundNotes: "Klidná hudba pokračuje.",
            visualNotes: "Detail, mop v ruce, odlesk ledu.",
          }),
        ],
      };
    },
  },
  {
    id: "friendly-match",
    timeOfDay: "evening",
    build: (x) => {
      const { coach, captain, goalie, treasurer } = x.cast;
      return {
        locationId: x.place("zimni-stadion"),
        timeOfDay: "evening",
        summary: "Přátelský zápas s hasiči – a komentář, který nikdo nechtěl.",
        shots: [
          shot({
            shotType: "wide",
            durationSec: 5,
            charactersInFrame: ids(captain, goalie),
            action: "Zápas v plném proudu, hasiči v červených dresech útočí.",
            dialogue: [],
            soundNotes: "Fandění, píšťalka, rány puků.",
            visualNotes: "Celek z tribuny, světla nad ledem.",
          }),
          shot({
            shotType: "medium",
            durationSec: 9,
            charactersInFrame: ids(treasurer, coach),
            action: `${x.nm(treasurer)} komentuje do školního megafonu, ${x.nm(coach)} vedle něj kouše čepici.`,
            dialogue: [
              line(treasurer, "Hasiči útočí! Pokud dají gól, stojí nás to jedno pivo na sázku!", "napětí", "do megafonu, rychle"),
              line(coach, "Nesázej se o kasu! Kasa je posvátná!", "panika", "křičí")],
            soundNotes: "Zkreslený zvuk megafonu.",
            visualNotes: "Polocelek u střídačky, megafon v popředí.",
          }),
          shot({
            shotType: "close-up",
            durationSec: 5,
            charactersInFrame: ids(goalie),
            action: `${x.nm(goalie)} se natáhne a chytí puk na poslední chvíli.`,
            dialogue: [line(goalie, "Zeď stojí!", "triumf", "zvolá")],
            soundNotes: "Výkřik davu, úder bubnu.",
            visualNotes: "Detail, zpomalený zákrok.",
          }),
          shot({
            shotType: "over-the-shoulder",
            durationSec: 8,
            charactersInFrame: ids(captain, coach),
            action: `${x.nm(captain)} přijede ke střídačce a podává trenérovi puk.`,
            dialogue: [
              line(captain, "Remíza a hasiči chtějí odvetu. Prý nás mají rádi.", "radost", "zadýchaně"),
              line(coach, x.catchphrase(coach), "spokojenost", "dojatě")],
            soundNotes: "Potlesk, siréna hasičského auta jako pozdrav.",
            visualNotes: "Přes rameno trenéra, hasiči mávají v pozadí.",
          }),
          shot({
            shotType: "medium",
            durationSec: 8,
            charactersInFrame: ids(treasurer, goalie),
            action: `${x.nm(treasurer)} běží k brankáři se zápisníkem.`,
            dialogue: [
              line(treasurer, "Hasiči nabízejí, že nám po zápase umyjí rolbu. Zdarma!", "nadšení", "rychle, nadšeně"),
              line(goalie, "Hlavně ať ji nehasí. Ona jen tak kouří.", "humor", "suše"),
            ],
            soundNotes: "Fandění, siréna v dálce.",
            visualNotes: "Polocelek u střídačky, hasiči v pozadí.",
          }),
        ],
      };
    },
  },
];

/** Hrubý odhad délky scény (stejná logika jako kontrola tempa, bez konfigurace). */
export function roughSceneSec(scene: DraftScene, charsPerSecond = 14): number {
  return scene.shots.reduce((sum, s) => {
    if (!s.dialogue.length) return sum + s.durationSec;
    const speech = s.dialogue.reduce((a, d) => a + Math.max(0.6, d.text.length / charsPerSecond + 0.25), 0);
    return sum + Math.max(1.5, 0.2 + speech + 0.3 * (s.dialogue.length - 1) + 0.4);
  }, 0);
}
