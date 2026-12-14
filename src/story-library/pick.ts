import type { Character, CommunityState, LibraryUsage, WorldState } from "../domain";
import { createRng } from "../shared/random";
import { LIBRARY_SECTIONS, type LibraryDilemma, type LibraryItem, type LibraryKind, type StoryLibrary } from "./schema";

/** Výběr z katalogu pro jeden díl – generátor ho dostane jako inspiraci. */
export interface LibraryPick {
  scenes: LibraryItem[];
  twists: LibraryItem[];
  dilemmas: LibraryDilemma[];
  fallbacks: LibraryItem[];
  /** Čemu se vyhnout: názvy položek a motivy (tagy) z posledních dílů. */
  avoid: { titles: string[]; tags: string[] };
}

export interface PickOptions {
  world: WorldState;
  characters: readonly Character[];
  episodeNumber: number;
  cooldownEpisodes: number;
  tagCooldownEpisodes: number;
  offer: Record<LibraryKind, number>;
  /** Seed – stejný vstup = stejný výběr (opakovatelné testy, deterministická šablona). */
  seed: string;
}

export const EMPTY_PICK: LibraryPick = { scenes: [], twists: [], dilemmas: [], fallbacks: [], avoid: { titles: [], tags: [] } };

/**
 * Vybere z katalogu čerstvé položky:
 *  1. vyřadí položky použité (nebo nabídnuté) v posledních `cooldownEpisodes` dílech,
 *  2. vyřadí položky, jejichž požadavky svět nesplňuje (postavy, lokace, příznaky),
 *  3. zbylé seřadí podle váhy × náhody × penalizace motivů z posledních dílů a nepoužitých upřednostní,
 *  4. při výběru víc položek hlídá, aby neměly stejné motivy.
 * Když je druh vyčerpaný, vezme nejdéle nepoužité položky (katalog se „protočí“).
 */
export function pickFromLibrary(lib: StoryLibrary, opts: PickOptions): LibraryPick {
  const usage = opts.world.community?.libraryUsage ?? [];
  const rng = createRng(`${opts.seed}:${opts.episodeNumber}`);
  const recentTags = recentTagsOf(lib, usage, opts.episodeNumber, opts.tagCooldownEpisodes);
  const pickKind = <T extends LibraryItem>(kind: LibraryKind, items: readonly T[]): T[] => {
    const count = opts.offer[kind];
    if (count <= 0 || items.length === 0) return [];
    const eligible = items.filter((it) => requirementsMet(it, opts.world, opts.characters));
    const lastUse = (id: string) => lastEpisodeUsed(usage, id);
    const fresh = eligible.filter((it) => {
      const last = lastUse(it.id);
      return last === null || opts.episodeNumber - last > opts.cooldownEpisodes;
    });
    // Vyčerpaný druh: nejdéle nepoužité položky.
    const pool = fresh.length >= count ? fresh : [...eligible].sort((a, b) => (lastUse(a.id) ?? -1) - (lastUse(b.id) ?? -1));
    const pickedTags = new Set<string>();
    const scored = pool.map((it) => ({ it, base: it.weight * (0.25 + rng()) * (lastUse(it.id) === null ? 1.5 : 1) }));
    const out: T[] = [];
    while (out.length < count && scored.length > 0) {
      let best = 0;
      let bestScore = -1;
      scored.forEach((s, i) => {
        const clash = s.it.tags.filter((t) => recentTags.has(t)).length + 2 * s.it.tags.filter((t) => pickedTags.has(t)).length;
        const score = s.base * 0.35 ** clash;
        if (score > bestScore) {
          bestScore = score;
          best = i;
        }
      });
      const [chosen] = scored.splice(best, 1);
      out.push(chosen!.it);
      for (const t of chosen!.it.tags) pickedTags.add(t);
    }
    return out;
  };
  return {
    scenes: pickKind("scene", lib.scenes),
    twists: pickKind("twist", lib.twists),
    dilemmas: pickKind("dilemma", lib.dilemmas),
    fallbacks: pickKind("fallback", lib.fallbacks),
    avoid: { titles: recentTitlesOf(lib, usage, opts.episodeNumber, opts.cooldownEpisodes), tags: [...recentTags] },
  };
}

/** Splňuje svět požadavky položky? (aktivní postavy, existující lokace, příznaky) */
export function requirementsMet(item: LibraryItem, world: WorldState, characters: readonly Character[]): boolean {
  const r = item.requires;
  const active = new Set(characters.filter((c) => c.status === "active").map((c) => c.id));
  if (!r.characters.every((id) => active.has(id))) return false;
  const locations = new Set(world.locations.map((l) => l.id));
  if (!r.locations.every((id) => locations.has(id))) return false;
  if (!Object.entries(r.flags).every(([k, v]) => world.flags[k] === v)) return false;
  if (r.notFlags.some((k) => world.flags[k] !== undefined && world.flags[k] !== false)) return false;
  return true;
}

function lastEpisodeUsed(usage: readonly LibraryUsage[], itemId: string): number | null {
  let last: number | null = null;
  for (const u of usage) if (u.itemId === itemId && (last === null || u.episode > last)) last = u.episode;
  return last;
}

function findItem(lib: StoryLibrary, id: string): LibraryItem | undefined {
  for (const key of Object.values(LIBRARY_SECTIONS)) {
    const hit = (lib[key] as LibraryItem[]).find((i) => i.id === id);
    if (hit) return hit;
  }
  return undefined;
}

function recentTagsOf(lib: StoryLibrary, usage: readonly LibraryUsage[], episode: number, window: number): Set<string> {
  const tags = new Set<string>();
  for (const u of usage) {
    if (u.how !== "used" || episode - u.episode > window) continue;
    for (const t of findItem(lib, u.itemId)?.tags ?? []) tags.add(t);
  }
  return tags;
}

function recentTitlesOf(lib: StoryLibrary, usage: readonly LibraryUsage[], episode: number, window: number): string[] {
  const titles: string[] = [];
  for (const u of [...usage].reverse()) {
    if (u.how !== "used" || episode - u.episode > window) continue;
    const item = findItem(lib, u.itemId);
    if (item && !titles.includes(item.title)) titles.push(item.title);
  }
  return titles.slice(0, 12);
}

/** ID všech položek výběru (pro evidenci „nabídnuto“). */
export function pickIds(pick: LibraryPick): { itemId: string; kind: LibraryKind }[] {
  return [
    ...pick.scenes.map((i) => ({ itemId: i.id, kind: "scene" as const })),
    ...pick.twists.map((i) => ({ itemId: i.id, kind: "twist" as const })),
    ...pick.dilemmas.map((i) => ({ itemId: i.id, kind: "dilemma" as const })),
    ...pick.fallbacks.map((i) => ({ itemId: i.id, kind: "fallback" as const })),
  ];
}

/**
 * Pořadí podle čerstvosti (pro interludia šablony): nikdy nepoužité a dávno použité napřed,
 * náhoda jen mezi stejně „starými“. Díky tomu se vedlejší linky v sérii střídají.
 */
export function orderByFreshness<T extends { id: string }>(items: readonly T[], usage: readonly LibraryUsage[], rng: () => number): T[] {
  return items
    .map((it) => ({ it, last: lastEpisodeUsed(usage, it.id) ?? -1, k: rng() }))
    .sort((a, b) => a.last - b.last || a.k - b.k)
    .map((x) => x.it);
}

/** Zapíše použití položek do stavu komunity (drží posledních `keep` záznamů). */
export function recordLibraryUsage(community: CommunityState, entries: readonly LibraryUsage[], keep = 300): CommunityState {
  if (entries.length === 0) return community;
  return { ...community, libraryUsage: [...community.libraryUsage, ...entries].slice(-keep) };
}
