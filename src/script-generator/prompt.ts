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
8. Díl končí cliffhangerem a hlasováním (nextVote) se dvěma smysluplnými, odlišnými možnostmi. Každá má dopad na kasu (treasuryDelta, -100 až +100) – obvykle jedna láká penězi, druhá srdcem.
9. worldFlags používej jen pro trvalé změny (např. status postavy, nový vztah, ztracený předmět).
10. Rodinný humor: žádné vulgarity, násilí jen slapstickové.`;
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
  const { world, round, episodeNumber } = input;
  const result = round.result!;
  const winner = round.options.find((o) => o.id === result.winnerOptionId)!;
  const milestone = nextMilestone(world);
  const recentLog = world.storyLog.slice(-8);
  const recentDecisions = world.decisionHistory.slice(-5);

  return `Napiš díl č. ${episodeNumber}.

## Rozhodnutí komunity (osa dílu)
Otázka: ${round.question}
Kontext: ${round.context || "–"}
Možnosti:
${round.options.map((o) => `- ${o.id}: ${o.label} – ${o.description}`).join("\n")}
Výsledek: vyhrála možnost ${winner.id} „${winner.label}“ (${result.note})
Hlasy: ${result.tally.map((t) => `${t.optionId}=${t.weight} b. / ${t.votes} hlasů`).join(", ")}

## Stav světa
- Klubová kasa: ${world.treasury.balance} ${world.treasury.currency}
- Nejbližší milník: ${milestone ? `${milestone.title} při ${milestone.threshold} ${world.treasury.currency}` : "všechny milníky splněny"}
- Dosažené milníky: ${world.milestones.filter((m) => m.reached).map((m) => m.title).join(", ") || "žádné"}
- Příznaky světa: ${JSON.stringify(world.flags)}

## Kronika (předchozí díly)
${recentLog.map((e) => `- Díl ${e.episode} „${e.title}“: ${e.summary}`).join("\n") || "- (zatím nic)"}

## Poslední rozhodnutí komunity
${recentDecisions.map((d) => `- Díl ${d.episode}: ${d.question} → ${d.winningLabel}`).join("\n") || "- (zatím žádná)"}

Vrať celý díl ve strukturovaném formátu.`;
}
