import type { Character, EpisodeScript, Shot } from "../domain";
import type { PublishConfig } from "./config";
import { episodeTiming, truncate, ytText } from "./timeline";

export interface ClipCandidate {
  id: string;
  title: string;
  sceneNumber: number;
  shotNumbers: number[];
  startTimeSeconds: number;
  durationSeconds: number;
  endTimeSeconds: number;
  score: number;
  /** Proč byl úsek vybrán (pro schvalovatele). */
  reasons: string[];
  quote: { speaker: string; text: string } | null;
  /** Vyříznutý soubor (vyplní příprava balíčku), relativně k OUTPUT_DIR. */
  file: string | null;
}

const STRONG_EMOTION = /(překvap|šok|vyděš|naštv|vztek|zuř|panik|křič|nadšen|radost|smích|směj|jásá|zoufal|výbuch|hrůz)/i;
const HUMOR = /(humor|vtip|ironi|sarkas|pointa|komick|přehnan|pantomim)/i;
const STAKES = /(puk|kasa|peněz|peníze|zaplat|odměn|prodat|rozhodnut|hlasov|zápas|postup)/i;

interface ShotScore {
  shot: Shot;
  start: number;
  end: number;
  score: number;
  reasons: string[];
  best: { speaker: string; text: string; weight: number } | null;
}

function scoreShot(shot: Shot, start: number, end: number, characters: Character[]): ShotScore {
  const reasons = new Set<string>();
  let score = 0;
  let best: ShotScore["best"] = null;
  for (const line of shot.dialogue) {
    const ch = characters.find((c) => c.id === line.characterId);
    let w = 1;
    if (STRONG_EMOTION.test(`${line.emotion} ${line.delivery}`)) {
      w += 2;
      reasons.add("silná emoce");
    }
    if (HUMOR.test(`${line.emotion} ${line.delivery}`)) {
      w += 1.5;
      reasons.add("humor / pointa");
    }
    if (ch?.catchphrases.some((p) => p.length > 3 && line.text.toLowerCase().includes(p.toLowerCase().replace(/[„“".!?…]/g, "").slice(0, 24)))) {
      w += 3;
      reasons.add(`hláška postavy ${ch.nickname ?? ch.name}`);
    }
    if (STAKES.test(line.text)) {
      w += 1.5;
      reasons.add("jde o peníze / rozhodnutí");
    }
    if (/[!?]/.test(line.text)) w += 0.5;
    score += w;
    if (!best || w > best.weight) best = { speaker: ch ? (ch.nickname ?? ch.name) : line.characterId, text: line.text, weight: w };
  }
  if (shot.dialogue.length >= 2) reasons.add("výměna replik");
  if (!shot.dialogue.length && HUMOR.test(`${shot.action} ${shot.visualNotes}`)) {
    score += 2;
    reasons.add("vizuální gag");
  }
  if (shot.shotType === "close-up" || shot.shotType === "extreme-close-up") score += 0.5;
  return { shot, start, end, score, reasons: [...reasons], best };
}

/**
 * Výběr nejzajímavějších úseků pro krátké ukázky (Shorts, Reels, TikTok, upoutávky):
 * okna navazujících záběrů v rámci jedné scény o délce minSec–maxSec, hodnocená podle emocí,
 * humoru, hlášek postav, výměny replik a toho, jestli jde o peníze / rozhodnutí komunity.
 * Úseky se nepřekrývají a dává se přednost různým scénám.
 */
export function selectClips(episode: EpisodeScript, characters: Character[], cfg: PublishConfig["clips"]): { clips: ClipCandidate[]; measured: boolean } {
  const timing = episodeTiming(episode);
  if (cfg.count === 0) return { clips: [], measured: timing.measured };
  const candidates: Omit<ClipCandidate, "id" | "file">[] = [];

  for (const t of timing.scenes) {
    // Časy záběrů: ze studia, nebo poměrně podle durationSec.
    let cursor = t.start;
    const shots = t.scene.shots.map((shot) => {
      const start = timing.measured && shot.startTimeSeconds !== undefined ? shot.startTimeSeconds : cursor;
      const end = timing.measured && shot.endTimeSeconds !== undefined ? shot.endTimeSeconds : cursor + shot.durationSec;
      cursor = end;
      return scoreShot(shot, start, end, characters);
    });
    for (let i = 0; i < shots.length; i++) {
      for (let j = i; j < shots.length; j++) {
        const start = Math.max(0, shots[i]!.start - cfg.padBeforeSec);
        const end = Math.min(timing.total, shots[j]!.end + cfg.padAfterSec);
        const duration = end - start;
        if (duration > cfg.maxSec) break;
        if (duration < cfg.minSec) continue;
        const window = shots.slice(i, j + 1);
        const raw = window.reduce((s, x) => s + x.score, 0);
        if (raw <= 0) continue;
        // Hustota (body za sekundu) s mírnou preferencí 15–30 s dlouhých úseků.
        const lengthFit = duration < 12 ? 0.85 : duration > 35 ? 0.9 : 1;
        const score = Math.round(((raw / Math.sqrt(duration)) * lengthFit) * 100) / 100;
        const best = window.map((w) => w.best).filter((b) => b !== null).sort((a, b) => b.weight - a.weight)[0] ?? null;
        const reasons = [...new Set(window.flatMap((w) => w.reasons))];
        candidates.push({
          title: best ? `„${truncate(ytText(best.text), 70)}“ – ${best.speaker}` : truncate(ytText(t.scene.summary), 80),
          sceneNumber: t.scene.sceneNumber,
          shotNumbers: window.map((w) => w.shot.shotNumber),
          startTimeSeconds: r3(start),
          durationSeconds: r3(duration),
          endTimeSeconds: r3(end),
          score,
          reasons: reasons.length ? reasons : ["dialog"],
          quote: best ? { speaker: best.speaker, text: best.text } : null,
        });
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.startTimeSeconds - b.startTimeSeconds);
  const chosen: typeof candidates = [];
  const overlaps = (a: (typeof candidates)[number], b: (typeof candidates)[number]) => a.startTimeSeconds < b.endTimeSeconds && b.startTimeSeconds < a.endTimeSeconds;
  // 1. kolo: nejlepší úsek z každé scény, 2. kolo: doplnit z libovolné scény.
  for (const pass of [true, false]) {
    for (const c of candidates) {
      if (chosen.length >= cfg.count) break;
      if (chosen.some((x) => overlaps(x, c))) continue;
      if (pass && chosen.some((x) => x.sceneNumber === c.sceneNumber)) continue;
      chosen.push(c);
    }
  }
  const clips = chosen.map((c, i) => ({ ...c, id: `clip-${String(i + 1).padStart(2, "0")}`, file: null }));
  return { clips, measured: timing.measured };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
