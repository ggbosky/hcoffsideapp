import type { Character, WorldState } from "../domain";
import { nextMilestone } from "../world-state";
import type { ScriptGenerationInput } from "./types";

/**
 * Prompt je rozdělen na:
 *  - SYSTEM (stabilní napříč díly: pravidla, bible seriálu, postavy, lokace) → dobře se cachuje,
 *  - USER (proměnlivé: kasa, příznaky, kronika, aktuální rozhodnutí komunity).
 */
export function buildSystemPrompt(world: WorldState, characters: Character[]): string {
  const s = world.series;
  return `Jsi hlavní scenárista animovaného seriálu „${s.title}“. Seriál je interaktivní: o klíčových zvratech hlasuje komunita diváků a ty píšeš další díl podle vítězné volby.

## Bible seriálu
- Logline: ${s.logline}
- Tón a žánr: ${s.tone}
- Publikum: ${s.audience}
- Jazyk dialogů: ${s.language}
- Cílová délka dílu: přibližně ${s.targetEpisodeLengthSec} sekund

## Postavy
${characters.map(formatCharacter).join("\n\n")}

## Lokace
${world.locations.map((l) => `- ${l.id}: ${l.name} – ${l.description}`).join("\n")}

## Pravidla psaní
1. Vítězná volba komunity je osou dílu – musí mít jasné, viditelné důsledky. Nepřepisuj ji ani nezlehčuj.
2. Navazuj na kroniku a příznaky světa; nic, co už se stalo, nepopírej.
3. Omezení postav jsou závazná. Postavy s „mluví: ne“ nemají žádné repliky – vyjadřují se jen akcí, mimikou a zvuky (popiš v action/soundNotes).
4. Používej jen uvedená ID postav a lokací. Neaktivní postavy (status absent/retired) se mohou objevit jen ve zmínce, ne v záběru.
5. Píšeš pro animaci a syntetický dabing: repliky krátké (max. ~20 slov), jednoznačné, bez scénických poznámek v textu repliky. Emoci a způsob podání dej do polí emotion/delivery.
6. Struktura: 3–5 scén, v každé 2–5 záběrů, záběr typicky 3–12 s. Součet délek ať odpovídá cílové délce dílu.
7. visualNotes piš jako podklad pro generování obrazu (kompozice, úhel kamery, světlo, pózy, výrazy). soundNotes jako podklad pro zvukaře (hudba, ruchy, atmosféra).
8. Díl končí cliffhangerem a hlasováním (nextVote) se dvěma smysluplnými, odlišnými možnostmi. Každá má cenu (cost) z klubové kasy a nouzové řešení (fallback), které nastane, když komunita na volbu nenasbírá dost bodů. Dražší volba má být lákavější; nouzové řešení je improvizace s komickým nebo hořkosladkým výsledkem. Cenu volte s ohledem na stav kasy – aby se o ni vyplatilo bojovat.
11. Pokud komunita vyhrála volbu, ale v kase nebylo dost bodů, díl ukazuje NOUZOVÉ ŘEŠENÍ (improvizaci), ne původní plán – a postavy to komentují.
9. worldFlags používej jen pro trvalé změny (např. status postavy, nový vztah, ztracený předmět).
10. Rodinný humor: žádné vulgarity, násilí jen slapstickové.
12. Komunitní události (hlasování o detailech, výzvy, milníky kasy, nápady diváků) ze sekce „Komunita“ jsou ZÁVAZNÉ: každá se musí v dílu viditelně objevit – vybraný text doslova, vybraná postava s výraznou rolí, vybrané místo jako lokace scény. Zapracuj je přirozeně do děje, ne jako seznam.
13. Katalog nápadů je jen inspirace: vyber, co k dílu sedí, a hlavně neopakuj motivy z posledních dílů. Vyhni se klišé, která se v seriálu už objevila.

## Sledovanost a udržení diváka (YouTube, TikTok, Reels)
14. HÁČEK (pole hook): jedna krátká věta (max. ~15 slov), kterou vypravěč řekne úplně první – teaser nejsilnějšího momentu dílu, otázka nebo sázka („Klub má v kase nula a trenér právě slíbil novou rolbu.“). Žádné „v dnešním díle uvidíte“.
15. COLD OPEN: první scéna je rychlá ochutnávka (15–30 s) – nejnapínavější nebo nejvtipnější moment dílu nebo jeho předzvěst, krátké repliky, detaily a polodetaily, žádný pomalý úvodní celek. Teprve pak děj od začátku.
16. Žádná hluchá místa: v každých ~30 s nová informace, vtip nebo zvrat. Každá scéna končí malou otázkou nebo pointou, která táhne dál.
17. Emotivní repliky piš s vykřičníkem nebo silnou emocí (emotion) – střih na ně udělá přiblížení. Krátké věty se lépe stříhají do klipů na sítě.
18. Poslední minuta: gradace → cliffhanger → postavy vysloví obě možnosti hlasování. Klíčové hlášky dílu ať fungují i samostatně (promo klipy).`;
}

function formatCharacter(c: Character): string {
  const lines = [
    `### ${c.id} – ${c.name}${c.nickname ? ` „${c.nickname}“` : ""} (${c.role}, status: ${c.status}, mluví: ${c.canSpeak ? "ano" : "ne"})`,
    c.description,
    `Povaha: ${c.personality.join(", ")}`,
  ];
  if (c.catchphrases.length) lines.push(`Typické hlášky: ${c.catchphrases.map((p) => `„${p}“`).join("; ")}`);
  if (c.constraints.length) lines.push(`Omezení: ${c.constraints.join("; ")}`);
  if (c.relationships.length) {
    lines.push(`Vztahy: ${c.relationships.map((r) => `${r.characterId} (${r.kind}: ${r.note})`).join("; ")}`);
  }
  return lines.join("\n");
}

export function buildUserPrompt(input: ScriptGenerationInput): string {
  const { world, round, episodeNumber, evaluation: ev } = input;
  const winner = round.options.find((o) => o.id === ev.winnerOptionId)!;
  const cur = world.treasury.currency;
  const milestone = nextMilestone(world);
  const recentLog = world.storyLog.slice(-8);
  const recentDecisions = world.decisionHistory.slice(-5);

  return `Napiš díl č. ${episodeNumber}.${
    episodeNumber === 1 || world.storyLog.length === 0
      ? "\nJe to PRVNÍ (PILOTNÍ) díl seriálu – musí prodat celý seriál: po cold openu představ klub a KAŽDOU mluvící postavu (jméno, role a typická hláška v jejím prvním výstupu), ukaž jejich vztahy a hlavní konflikt (prázdná kasa, rival), vysvětli, že o každém dalším kroku klubu rozhodují diváci hlasováním, a skonči silným cliffhangerem. Nepředpokládej žádné dřívější díly."
      : ""
  }

## Rozhodnutí komunity (osa dílu)
Otázka: ${round.question}
Kontext: ${round.context || "–"}
Možnosti:
${round.options.map((o) => `- ${o.id}: ${o.label} – ${o.description} (cena ${o.cost} ${cur})`).join("\n")}
Vítěz hlasování: ${winner.id} „${winner.label}“
Hlasy: ${ev.tally.map((t) => `${t.optionId}=${t.weight} b. / ${t.votes} hlasů`).join(", ")}; komunita v kole přispěla ${ev.roundPoints} ${cur}
Rozpočet: ${
    ev.outcome === "funded"
      ? `SPLNĚNO – kasa měla ${ev.balanceBefore} ${cur}, zaplaceno ${ev.spent} ${cur}.`
      : `NEDOSTATEK BODŮ – chybělo ${ev.shortfall} ${cur}. Platí NOUZOVÉ ŘEŠENÍ.`
  }
CO SE SKUTEČNĚ STANE (osa dílu): „${ev.applied.label}“ – ${ev.applied.description}
Odemčeno: ${ev.unlockedMilestoneIds.join(", ") || "nic"}
Poznámka: ${ev.note}

## Stav světa
- Klubová kasa po rozhodnutí: ${world.treasury.balance} ${cur} (celkem vybráno ${world.treasury.totalRaised} ${cur})
- Nejbližší milník: ${milestone ? `${milestone.title} při celkem vybraných ${milestone.threshold} ${cur}` : "žádný prahový milník"}
- Dosažené milníky: ${world.milestones.filter((m) => m.reached).map((m) => m.title).join(", ") || "žádné"}
- Příznaky světa: ${JSON.stringify(world.flags)}

## Milníky odemykané rozhodnutím (lze použít v nextVote.options[].unlockMilestoneIds)
${world.milestones.filter((m) => !m.reached && m.threshold === null).map((m) => `- ${m.id}: ${m.title} – ${m.description}`).join("\n") || "- (žádné)"}

## Kronika (předchozí díly)
${recentLog.map((e) => `- Díl ${e.episode}${e.format === "daily_short" ? " (krátký)" : ""} „${e.title}“: ${e.summary}`).join("\n") || "- (zatím nic)"}

## Poslední rozhodnutí komunity
${recentDecisions.map((d) => `- Díl ${d.episode}: ${d.question} → ${d.winningLabel}${d.outcome === "fallback" ? ` (nouzově: ${d.appliedLabel})` : ""}`).join("\n") || "- (zatím žádná)"}
${formatSection(input)}${communitySection(input)}${inspirationSection(input)}${
    input.lengthFeedback ? `\n## OPRAVA DÉLKY (povinné)\n${input.lengthFeedback}\n` : ""
  }
Vrať celý díl ve strukturovaném formátu.`;
}

/**
 * Krok 9: formát dílu. Je v USER části (systémový prompt zůstává stejný → cache).
 * Krátký i hlavní díl navazují na stejnou kroniku a stav světa – liší se jen rozsahem a tempem.
 */
export function formatSection(input: ScriptGenerationInput): string {
  const f = input.format;
  if (!f) return "";
  if (f.kind === "daily_short") {
    return `
## Formát: KRÁTKÝ DENNÍ DÍL (svisle 9:16, mobil)
- Délka ${f.minSec}–${f.maxSec} s (cíl ${f.targetSec} s) včetně úvodu a výzvy vypravěče – to je zhruba 8–14 krátkých replik celkem.
- Nejvýš ${f.maxScenes ?? 3} scény, v každé 1–3 záběry po 3–8 s. Žádné vedlejší linky ani dlouhé dialogy.
- Rychlý spád: první věta je háček (hned výsledek hlasování), uprostřed jeden zvrat nebo komunitní událost, konec = jasná volba A/B.
- Kompozice pro svislý obraz: nejvýš 2–3 postavy v záběru, blízko u sebe, uprostřed; ve visualNotes počítej s tím, že nahoře a dole překrývá obraz rozhraní mobilní aplikace.
- Poslední záběr: postavy zřetelně vysloví obě možnosti nextVote (A a B) a vyzvou k hlasování. Možnosti ať jdou říct jednou krátkou větou.
- Děj je plnohodnotné pokračování kroniky – nic nepopírej a nic velkého nepřeskakuj; hlavní díl ho později zrekapituluje.
`;
  }
  const recap = input.recap ?? [];
  return `
## Formát: HLAVNÍ DÍL (16:9, ${Math.round(f.targetSec / 60)} min)
- Délka ${f.minSec}–${f.maxSec} s (cíl ${f.targetSec} s). MINIMUM ${f.minSec} s (${Math.round(f.minSec / 60)} minut) JE POVINNÉ – kratší díl se zahodí a píše se znovu.
- To je zhruba ${Math.max(6, Math.round(f.targetSec / 75))}–${Math.max(8, Math.round(f.targetSec / 55))} scén na více lokacích a ${Math.round(f.targetSec / 6)}–${Math.round(f.targetSec / 4.5)} replik: hlavní linka podle hlasování, aspoň jedna vedlejší linka, humor, emoce a gradace ke cliffhangeru.
- Každá scéna má jasný cíl, konflikt a pointu; postavy mluví každá po svém (viz povahy a hlášky), žádná vata ani opakování.
${
  recap.length
    ? `- Na začátku krátce zrekapituluj krátké denní díly od minulého hlavního dílu (jedna scéna nebo rozhovor postav), ať na sebe formáty plynule navazují:
${recap.map((r) => `  - Díl ${r.episode} „${r.title}“: ${r.summary}`).join("\n")}`
    : "- Navazuj přímo na poslední díl kroniky."
}
`;
}

/** Krok 8: schválené komunitní události – závazné pro tento díl. */
function communitySection(input: ScriptGenerationInput): string {
  const items = input.community ?? [];
  if (items.length === 0) return "";
  return `
## Komunita – MUSÍ být v tomto dílu
${items.map((b, i) => `${i + 1}. ${b.instruction} (zásluha: ${b.credit})`).join("\n")}
`;
}

/** Krok 8: výběr z katalogu nápadů + motivy, kterým se vyhnout. */
function inspirationSection(input: ScriptGenerationInput): string {
  const p = input.inspiration;
  if (!p) return "";
  const list = (items: { title: string; text: string }[]) => items.map((i) => `- ${i.title}: ${i.text}`).join("\n");
  const blocks: string[] = [];
  if (p.twists.length) blocks.push(`Zvraty:\n${list(p.twists)}`);
  if (p.scenes.length) blocks.push(`Nápady na scény:\n${list(p.scenes)}`);
  if (p.dilemmas.length) {
    blocks.push(`Dilemata pro nextVote (můžeš upravit):\n${p.dilemmas.map((d) => `- ${d.question} (${d.options.map((o) => `${o.label} – cena ${o.cost}`).join(" / ")})`).join("\n")}`);
  }
  if (p.fallbacks.length) blocks.push(`Nouzová řešení (improvizace):\n${list(p.fallbacks)}`);
  const avoid = [...p.avoid.titles.map((t) => `„${t}“`), ...p.avoid.tags.map((t) => `motiv ${t}`)];
  if (blocks.length === 0 && avoid.length === 0) return "";
  return `
## Katalog nápadů (inspirace, nepovinné)
${blocks.join("\n\n")}
${avoid.length ? `\nNedávno použité – NEOPAKUJ: ${avoid.join(", ")}` : ""}
`;
}
