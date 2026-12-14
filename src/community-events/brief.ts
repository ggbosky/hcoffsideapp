import type { Character, CommunityEvent, EpisodeCommunity, EpisodeScript, WorldState } from "../domain";
import { KIND_LABELS, metricLabel, normalizeText } from "./engine";

/**
 * Podklad pro scénář: jedna schválená komunitní událost převedená na pokyn pro scenáristu
 * (Claude i šablona) a na kontrolní body, podle kterých se po napsání ověří, že v dílu opravdu je.
 */
export interface CommunityBrief {
  id: string;
  kind: CommunityEvent["kind"];
  title: string;
  /** Výsledek hlasování / odměna výzvy / milník – konkrétní hodnota, která má být v dílu. */
  value: string | null;
  /** Pokyn pro scenáristu (do promptu). */
  instruction: string;
  /** Texty, které se mají v dílu objevit (v replice, akci nebo vizuálu) – kontrola po napsání. */
  mustMention: string[];
  /** Postava, která má mít v dílu roli (hlasování o postavě). */
  characterId: string | null;
  /** Lokace, kde se má odehrát aspoň jedna scéna (hlasování o lokaci). */
  locationId: string | null;
  /** Komu poděkovat (autor nápadu, komunita). */
  credit: string;
}

export function buildCommunityBriefs(events: readonly CommunityEvent[], c: { world: WorldState; characters: readonly Character[] }): CommunityBrief[] {
  return events.map((ev) => {
    const value = ev.result?.value ?? null;
    const credit = ev.source.type === "viewer" ? `${ev.source.by}${ev.source.platform ? ` (${ev.source.platform})` : ""}` : "komunita fanoušků";
    const hint = ev.scriptHint ? ` Poznámka týmu: ${ev.scriptHint}` : "";
    const base = { id: ev.id, kind: ev.kind, title: ev.title, value, credit, characterId: null as string | null, locationId: null as string | null };
    const question = ev.poll?.question ?? ev.title;
    switch (ev.kind) {
      case "detail_vote": {
        const field = ev.poll?.field ?? "text";
        if (field === "character" && value) {
          const ch = c.characters.find((x) => x.id === value);
          return {
            ...base,
            characterId: value,
            instruction: `Komunita v hlasování „${question}“ vybrala postavu ${ch?.name ?? value} (${value}; ${ev.result?.detail ?? ""}). Dej jí v tomto dílu výraznou roli – aspoň jednu scénu, kde rozhoduje, exceluje nebo se jí něco stane.${hint}`,
            mustMention: [],
          };
        }
        if (field === "location" && value) {
          const loc = c.world.locations.find((l) => l.id === value);
          return {
            ...base,
            locationId: value,
            instruction: `Komunita v hlasování „${question}“ vybrala místo ${loc?.name ?? value} (${value}). Odehraj tam aspoň jednu scénu.${hint}`,
            mustMention: [],
          };
        }
        return {
          ...base,
          instruction:
            field === "text"
              ? `Komunita v hlasování „${question}“ vybrala text „${value}“ (${ev.result?.detail ?? ""}). Ukaž ho DOSLOVA v obraze (transparent, dres, tabule – visualNotes) a aspoň jednou ho vyslov v replice.${hint}`
              : `Komunita v hlasování „${question}“ vybrala: „${value}“ (${ev.result?.detail ?? ""}). Zapracuj to jako pevný detail děje.${hint}`,
          mustMention: value ? [value] : [],
        };
      }
      case "special_match":
        return {
          ...base,
          instruction: `Speciální zápas „${ev.title}“: ${ev.description}${value ? ` Komunita rozhodla: „${value}“.` : ""} Zařaď zápas (nebo přímou přípravu na něj) jako jednu ze scén.${hint}`,
          mustMention: [value ?? ev.title],
        };
      case "milestone":
        return {
          ...base,
          instruction: `Milník kasy „${ev.title}“ (${ev.result?.detail ?? "dosažen"}): ${ev.description} Komunita ho vybojovala svými body – ukaž, co se díky tomu změnilo, a postavy fanouškům poděkují.${hint}`,
          mustMention: [ev.result?.value ?? ev.title],
        };
      case "challenge":
        return {
          ...base,
          instruction: `Komunitní výzva „${ev.title}“ je splněná (${ev.result?.detail ?? `${ev.challenge?.progress} ${ev.challenge ? metricLabel(ev.challenge.metric) : ""}`}). Odměna: ${ev.challenge?.reward ?? value}. Ta se musí v dílu stát a postavy fanouškům poděkují.${hint}`,
          mustMention: [ev.challenge?.reward ?? value ?? ev.title],
        };
      case "idea":
        return {
          ...base,
          instruction: `Nápad diváka ${credit}: „${ev.title}${ev.description ? ` – ${ev.description}` : ""}“. Zapracuj ho přirozeně (vedlejší linka, gag nebo detail), ať ho autor pozná.${hint}`,
          mustMention: [ev.title],
        };
    }
  });
}

/** Všechen text dílu, ve kterém se hledá komunitní událost (repliky, akce, vizuál, shrnutí). */
function episodeText(ep: Pick<EpisodeScript, "title" | "synopsis" | "scenes" | "continuityNotes">): string {
  const parts: string[] = [ep.title, ep.synopsis, ...ep.continuityNotes];
  for (const s of ep.scenes) {
    parts.push(s.summary);
    for (const sh of s.shots) {
      parts.push(sh.action, sh.visualNotes, sh.soundNotes, ...sh.dialogue.map((d) => d.text));
    }
  }
  return normalizeText(parts.join(" "));
}

/**
 * Je fráze v textu? Nejdřív doslova (bez diakritiky a interpunkce), jinak aspoň 60 % jejích
 * významových slov (≥ 4 znaky) – scenárista smí větu přeformulovat, ale ne vynechat.
 */
export function mentions(haystack: string, phrase: string): boolean {
  const p = normalizeText(phrase);
  if (!p) return true;
  if (haystack.includes(p)) return true;
  const words = p.split(" ").filter((w) => w.length >= 4);
  if (words.length === 0) return false;
  const hits = words.filter((w) => haystack.includes(w.slice(0, Math.max(4, w.length - 2)))).length;
  return hits / words.length >= 0.6;
}

/** Ověří, že díl komunitní události opravdu obsahuje; co chybí, vrátí jako varování QA. */
export function checkCommunityIncorporation(
  ep: Pick<EpisodeScript, "title" | "synopsis" | "scenes" | "continuityNotes" | "cast">,
  briefs: readonly CommunityBrief[],
  libraryIds: readonly string[] = [],
): { community: EpisodeCommunity; warnings: string[] } {
  const text = episodeText(ep);
  const warnings: string[] = [];
  const events = briefs.map((b) => {
    const missing: string[] = [];
    for (const m of b.mustMention) if (!mentions(text, m)) missing.push(`„${m}“`);
    if (b.characterId && !ep.cast.includes(b.characterId)) missing.push(`postava ${b.characterId}`);
    if (b.locationId && !ep.scenes.some((s) => s.locationId === b.locationId)) missing.push(`lokace ${b.locationId}`);
    if (missing.length) warnings.push(`Komunita: ${KIND_LABELS[b.kind]} „${b.title}“ – v dílu chybí ${missing.join(", ")}.`);
    return { id: b.id, kind: b.kind, title: b.title, value: b.value, incorporated: missing.length === 0 };
  });
  return { community: { events, libraryIds: [...libraryIds] }, warnings };
}
