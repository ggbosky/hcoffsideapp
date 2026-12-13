/** FNV-1a hash – deterministický, aby šly výsledky (remízy, šablony) reprodukovat. */
export function hashString(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Deterministický výběr prvku podle seedu. */
export function seededPick<T>(items: readonly T[], seed: string): T {
  if (items.length === 0) throw new Error("seededPick: prázdné pole");
  return items[hashString(seed) % items.length] as T;
}

/** Malý deterministický PRNG (mulberry32) pro šablonový generátor. */
export function createRng(seed: string): () => number {
  let a = hashString(seed);
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
