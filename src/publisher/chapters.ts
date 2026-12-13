import type { EpisodeScript, WorldState } from "../domain";
import type { PublishConfig } from "./config";
import { episodeTiming, firstClause, truncate, ytText, ytTimestamp } from "./timeline";

export interface Chapter {
  startTimeSeconds: number;
  /** Do začátku další kapitoly (poslední = do konce dílu). */
  durationSeconds: number;
  timestamp: string;
  title: string;
  kind: "intro" | "story" | "vote";
  sceneNumbers: number[];
  locationId: string | null;
}

export interface ChapterList {
  chapters: Chapter[];
  /** Splňuje pravidla YouTube (začátek 0:00, aspoň 3 kapitoly, každá aspoň 10 s, vzestupně). */
  valid: boolean;
  /** Časy ze zvukového studia (true), nebo jen odhad ze scénáře (false). */
  measured: boolean;
  warnings: string[];
}

/**
 * Kapitoly z časové osy dílu:
 *   0:00 Úvod → dějové bloky (po sobě jdoucí scény na stejné lokaci = jeden blok) → výzva k hlasování.
 * Kratší kapitoly než `minChapterSec` se sloučí se sousední (YouTube by je jinak zahodil celé).
 */
export function buildChapters(episode: EpisodeScript, world: WorldState, cfg: PublishConfig["chapters"]): ChapterList {
  const timing = episodeTiming(episode);
  const warnings: string[] = [];
  if (!timing.measured) warnings.push("Kapitoly jsou odhad z délek záběrů ve scénáři – přesné časy budou po vygenerování audia.");
  const locationName = (id: string) => world.locations.find((l) => l.id === id)?.name ?? id;

  type Draft = Omit<Chapter, "durationSeconds" | "timestamp">;
  const drafts: Draft[] = [];
  const first = timing.scenes[0];
  if (first && first.start >= 1) {
    drafts.push({ startTimeSeconds: 0, title: `Úvod: ${episode.title}`, kind: "intro", sceneNumbers: [], locationId: null });
  }
  for (const t of timing.scenes) {
    const prev = drafts.at(-1);
    // Dějový blok = navazující scény na stejné lokaci.
    if (prev?.kind === "story" && prev.locationId === t.scene.locationId) {
      prev.sceneNumbers.push(t.scene.sceneNumber);
      continue;
    }
    const place = locationName(t.scene.locationId);
    const what = firstClause(t.scene.summary);
    drafts.push({
      startTimeSeconds: drafts.length === 0 ? 0 : t.start,
      title: what ? `${place}: ${what}` : place,
      kind: "story",
      sceneNumbers: [t.scene.sceneNumber],
      locationId: t.scene.locationId,
    });
  }
  if (timing.outroStart !== null && timing.outroStart > (drafts.at(-1)?.startTimeSeconds ?? 0)) {
    drafts.push({ startTimeSeconds: timing.outroStart, title: `Hlasování: ${firstClause(episode.nextVote.question)}`, kind: "vote", sceneNumbers: [], locationId: null });
  }

  // Sloučení krátkých kapitol (počítá se s časy zaokrouhlenými dolů, jak je zobrazí YouTube).
  const floor = (n: number) => Math.floor(n + 1e-6);
  const endOf = (i: number, list: Draft[]) => (i + 1 < list.length ? floor(list[i + 1]!.startTimeSeconds) : floor(timing.total));
  let merged = [...drafts];
  for (let changed = true; changed && merged.length > 1; ) {
    changed = false;
    for (let i = 0; i < merged.length; i++) {
      if (endOf(i, merged) - floor(merged[i]!.startTimeSeconds) >= cfg.minChapterSec) continue;
      if (i === 0) {
        // První (krátká) kapitola pohltí druhou a zůstane od 0:00.
        const next = merged[1]!;
        merged[0] = { ...next, startTimeSeconds: 0, sceneNumbers: [...merged[0]!.sceneNumbers, ...next.sceneNumbers] };
        merged.splice(1, 1);
      } else {
        const prev = merged[i - 1]!;
        // Krátká kapitola se připojí k předchozí (její scény patří do předchozího bloku).
        merged[i - 1] = { ...prev, sceneNumbers: [...prev.sceneNumbers, ...merged[i]!.sceneNumbers] };
        merged.splice(i, 1);
      }
      changed = true;
      break;
    }
  }
  merged = merged.filter((c, i) => i === 0 || floor(c.startTimeSeconds) > floor(merged[i - 1]!.startTimeSeconds));

  const chapters: Chapter[] = merged.map((c, i) => {
    const end = i + 1 < merged.length ? merged[i + 1]!.startTimeSeconds : timing.total;
    return {
      ...c,
      title: truncate(ytText(c.title), cfg.maxTitleChars),
      startTimeSeconds: Math.round(c.startTimeSeconds * 1000) / 1000,
      durationSeconds: Math.round((end - c.startTimeSeconds) * 1000) / 1000,
      timestamp: ytTimestamp(c.startTimeSeconds),
    };
  });
  const valid =
    chapters.length >= 3 &&
    chapters[0]!.startTimeSeconds === 0 &&
    chapters.every((c, i) => endOf(i, merged) - floor(c.startTimeSeconds) >= cfg.minChapterSec);
  if (!valid) warnings.push(`YouTube kapitoly nezobrazí (potřebuje aspoň 3 kapitoly po ${cfg.minChapterSec} s, díl má ${chapters.length}).`);
  return { chapters, valid, measured: timing.measured, warnings };
}

/** Kapitoly jako řádky do popisu videa. */
export function formatChapters(list: ChapterList): string {
  return list.chapters.map((c) => `${c.timestamp} ${c.title}`).join("\n");
}
