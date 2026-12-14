import { narrationTexts } from "../audio";
import type { Character, EpisodeScript, Shot, WorldState } from "../domain";
import type { EpisodeTimeline, TimedShot } from "../pacing";
import { truncate, ytText } from "../publisher/timeline";
import { clipCaption } from "./captions";
import { clipTimeline, type ClipTimingOptions } from "./timeline";
import type { ClipKind, ClipPlan, ClipsConfig, ClipSubtitle, EpisodeClip } from "./types";

/*
 * Generátor krátkých klipů / highlightů (krok 6).
 *
 * Z časové osy dílu vybere 2–4 nepřekrývající se úseky o délce minSec–maxSec (výchozí 20–60 s):
 *   humor – nejvtipnější repliky a gagy (humor v emocích/podání, hlášky postav, maskot, pointy „!“),
 *   twist – klíčový zvrat (silné emoce, peníze a rozhodnutí, protivník; váha roste ke konci dílu),
 *   vote  – závěr dílu: cliffhanger + výzva vypravěče k hlasování (končí s koncem dílu).
 * Úseky začínají a končí na hranici záběru (s malou rezervou), mohou přecházet přes střih scény.
 */

const STRONG_EMOTION = /(překvap|šok|vyděš|naštv|vztek|zuř|panik|křič|nadšen|radost|smích|směj|jásá|zoufal|výbuch|hrůz|napět|strach|triumf|výhrůž)/i;
const HUMOR = /(humor|vtip|ironi|sarkas|pointa|komick|přehnan|pantomim|pobaven|škodolib|smích|směj)/i;
const STAKES = /(puk|kasa|kase|peněz|peníze|zaplat|odměn|prodat|rozhodnut|hlasov|zápas|postup|sponzor|rolb)/i;

interface ShotScore {
  shot: TimedShot;
  humor: number;
  twist: number;
  reasons: { humor: string[]; twist: string[] };
  best: { speaker: string; text: string; humor: number; twist: number } | null;
}

export interface PlanClipsInput {
  episode: EpisodeScript;
  characters: Character[];
  world: Pick<WorldState, "series">;
  config: ClipsConfig;
  timing: ClipTimingOptions | null;
  /** Odkaz na hlasování do popisku klipu „vote“ (publish.json › metadata.voteUrl). */
  voteUrl?: string | null;
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;

export function planClips(input: PlanClipsInput): ClipPlan {
  const { episode, characters, config } = input;
  const timeline = clipTimeline(episode, characters, input.world, input.timing);
  const warnings: string[] = [];
  const total = timeline.total;
  const base = { episodeId: episode.id, measured: timeline.measured, totalSec: r3(total) };
  if (config.count === 0) return { ...base, clips: [], warnings };
  if (total < config.minSec) {
    warnings.push(`Díl je kratší (${Math.round(total)} s) než nejkratší klip (${config.minSec} s) – klipy se nevybraly.`);
    return { ...base, clips: [], warnings };
  }

  const shots = timeline.scenes.flatMap((s) => s.shots);
  const scored = shots.map((s) => scoreShot(s, episode, characters, total));

  // Pořadí druhů: dle nastavení; víc klipů než druhů = další humor/twist.
  const wanted: ClipKind[] = [];
  for (let i = 0; wanted.length < config.count && i < 12; i++) wanted.push(config.kinds[i % config.kinds.length]!);
  const chosen: Omit<EpisodeClip, "id" | "caption" | "hashtags" | "hook" | "file" | "files">[] = [];
  const overlaps = (a: { startTimeSeconds: number; endTimeSeconds: number }, b: { startTimeSeconds: number; endTimeSeconds: number }) =>
    a.startTimeSeconds < b.endTimeSeconds - 0.5 && b.startTimeSeconds < a.endTimeSeconds - 0.5;

  // Výzva k hlasování má pevné místo (konec dílu) – vybere se první, ostatní se jí vyhnou.
  if (wanted.includes("vote")) {
    const vote = voteWindow(timeline, scored, config, episode, characters);
    if (vote) chosen.push(vote);
    else warnings.push("Klip s výzvou k hlasování se nevešel do nastavené délky.");
  }
  for (const kind of wanted.filter((k) => k !== "vote")) {
    const candidates = windows(scored, kind, config, total).filter((c) => !chosen.some((x) => overlaps(x, c)));
    // Preferuj jiné scény než už vybrané klipy.
    const fresh = candidates.filter((c) => !chosen.some((x) => x.sceneNumbers.some((n) => c.sceneNumbers.includes(n))));
    const pick = fresh[0] ?? candidates[0];
    if (pick) chosen.push(pick);
    else warnings.push(`Pro klip „${kind}“ se nenašel vhodný nepřekrývající se úsek.`);
  }

  const clips = chosen
    .sort((a, b) => a.startTimeSeconds - b.startTimeSeconds)
    .map((c, i) => {
      const id = `clip-${String(i + 1).padStart(2, "0")}`;
      const text = clipCaption({ kind: c.kind, quote: c.quote, episode, voteUrl: input.voteUrl ?? null, seriesTitle: input.world.series.title, config, sceneSummary: sceneSummary(episode, c.sceneNumber) });
      const subtitles = clipSubtitles(timeline, c.startTimeSeconds, c.endTimeSeconds, characters, episode, input);
      return { ...c, id, ...text, subtitles, file: null, files: { vertical: null, srt: null, vtt: null, caption: null } } satisfies EpisodeClip;
    });
  return { ...base, clips, warnings };
}

function scoreShot(shot: TimedShot, episode: EpisodeScript, characters: Character[], total: number): ShotScore {
  const source = episode.scenes.find((s) => s.sceneNumber === shot.sceneNumber)?.shots.find((s) => s.shotNumber === shot.shotNumber) as Shot | undefined;
  const hr = new Set<string>();
  const tr = new Set<string>();
  let humor = 0;
  let twist = 0;
  let best: ShotScore["best"] = null;
  for (const line of source?.dialogue ?? []) {
    const ch = characters.find((c) => c.id === line.characterId);
    const mood = `${line.emotion} ${line.delivery}`;
    let h = 0.3;
    let t = 0.3;
    if (HUMOR.test(mood)) {
      h += 2.5;
      hr.add("humor / pointa");
    }
    if (ch?.catchphrases.some((p) => p.length > 3 && line.text.toLowerCase().includes(p.toLowerCase().replace(/[„“".!?…]/g, "").slice(0, 24)))) {
      h += 2;
      hr.add(`hláška postavy ${ch.nickname ?? ch.name}`);
    }
    if (ch?.role === "comic-relief") h += 0.5;
    if (/!/.test(line.text)) h += 0.4;
    if (STRONG_EMOTION.test(mood)) {
      t += 2.5;
      tr.add("silná emoce");
    }
    if (STAKES.test(line.text)) {
      t += 1.5;
      tr.add("jde o peníze / rozhodnutí");
    }
    if (ch?.role === "antagonist") {
      t += 1.5;
      tr.add("protivník");
    }
    if (/\?/.test(line.text)) t += 0.3;
    humor += h;
    twist += t;
    if (!best || h + t > best.humor + best.twist) best = { speaker: ch ? (ch.nickname ?? ch.name) : line.characterId, text: line.text, humor: h, twist: t };
  }
  if (source && !source.dialogue.length && HUMOR.test(`${source.action} ${source.visualNotes} ${source.soundNotes}`)) {
    humor += 2;
    hr.add("vizuální gag");
  }
  if (source && !source.dialogue.length && /(pirueta|uklouz|pád|padá|shodí|couv)/i.test(source.action)) {
    humor += 1.5;
    hr.add("slapstick");
  }
  if (source && (source.dialogue.length >= 2 || shot.cast.length >= 2)) hr.add("výměna replik");
  // Zvrat má větší váhu ve druhé polovině dílu (gradace k cliffhangeru).
  twist *= 0.8 + 0.6 * Math.min(1, shot.start / Math.max(1, total));
  return { shot, humor, twist, reasons: { humor: [...hr], twist: [...tr] }, best };
}

type Candidate = Omit<EpisodeClip, "id" | "caption" | "hashtags" | "hook" | "file" | "files">;

/** Všechna okna navazujících záběrů v povolené délce, seřazená podle skóre daného druhu. */
function windows(scored: ShotScore[], kind: "humor" | "twist", cfg: ClipsConfig, total: number): Candidate[] {
  const out: Candidate[] = [];
  for (let i = 0; i < scored.length; i++) {
    for (let j = i; j < scored.length; j++) {
      const first = scored[i]!.shot;
      const last = scored[j]!.shot;
      const start = Math.max(0, first.start - cfg.padBeforeSec);
      const end = Math.min(total, last.start + last.duration + cfg.padAfterSec);
      const duration = end - start;
      if (duration > cfg.maxSec) break;
      if (duration < cfg.minSec) continue;
      const window = scored.slice(i, j + 1);
      const raw = window.reduce((s, x) => s + x[kind], 0);
      if (raw <= 0) continue;
      const scenes = [...new Set(window.map((w) => w.shot.sceneNumber))];
      // Hustota zajímavosti (body za sekundu), mírná preference 25–45 s a jedné scény.
      const fit = duration < 25 ? 0.92 : duration > 45 ? 0.9 : 1;
      const coherence = scenes.length === 1 ? 1 : scenes.length === 2 ? 0.93 : 0.8;
      const score = Math.round((raw / Math.sqrt(duration)) * fit * coherence * 100) / 100;
      const best = window
        .map((w) => w.best)
        .filter((b) => b !== null)
        .sort((a, b) => b[kind] - a[kind])[0] ?? null;
      const reasons = [...new Set(window.flatMap((w) => w.reasons[kind]))];
      out.push({
        kind,
        title: "",
        sceneNumber: scenes[0]!,
        sceneNumbers: scenes,
        shotNumbers: window.map((w) => w.shot.shotNumber),
        startTimeSeconds: r3(start),
        durationSeconds: r3(duration),
        endTimeSeconds: r3(end),
        score,
        reasons: reasons.length ? reasons : ["dialog"],
        quote: best ? { speaker: best.speaker, text: best.text } : null,
        subtitles: [],
      });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.startTimeSeconds - b.startTimeSeconds);
}

/** Závěr dílu: od začátku záběru tak, aby klip trval minSec–maxSec a končil s koncem dílu. */
function voteWindow(timeline: EpisodeTimeline, scored: ShotScore[], cfg: ClipsConfig, episode: EpisodeScript, characters: Character[]): Candidate | null {
  const end = timeline.total;
  const lastScene = timeline.scenes.at(-1);
  if (!lastScene) return null;
  const shots = timeline.scenes.flatMap((s) => s.shots);
  // Začátky záběrů, ze kterých klip vyjde v povolené délce; preferuj začátek poslední scény, jinak co nejdelší kontext do ~40 s.
  const starts = shots.map((s) => Math.max(0, s.start - cfg.padBeforeSec)).filter((st) => end - st >= cfg.minSec - 0.001 && end - st <= cfg.maxSec + 0.001);
  if (!starts.length) return null;
  const sceneStart = Math.max(0, lastScene.start - cfg.padBeforeSec);
  const start = starts.includes(sceneStart) ? sceneStart : starts.reduce((best, st) => (Math.abs(end - st - 40) < Math.abs(end - best - 40) ? st : best), starts[0]!);
  const inside = scored.filter((s) => s.shot.start >= start - 0.001);
  const scenes = [...new Set(inside.map((s) => s.shot.sceneNumber))];
  const q = episode.nextVote.question;
  const lead = inside.flatMap((s) => (s.best ? [s.best] : [])).find((b) => b.text.includes("?")) ?? null;
  void characters;
  return {
    kind: "vote",
    title: "",
    sceneNumber: scenes[0] ?? lastScene.sceneNumber,
    sceneNumbers: scenes.length ? scenes : [lastScene.sceneNumber],
    shotNumbers: inside.map((s) => s.shot.shotNumber),
    startTimeSeconds: r3(start),
    durationSeconds: r3(end - start),
    endTimeSeconds: r3(end),
    score: Math.round(inside.reduce((s, x) => s + x.twist, 0) * 100) / 100,
    reasons: ["cliffhanger", timeline.outro ? "výzva vypravěče k hlasování" : "konec dílu", "otázka pro komunitu"],
    quote: lead ? { speaker: lead.speaker, text: lead.text } : { speaker: "Vypravěč", text: q },
    subtitles: [],
  };
}

function sceneSummary(episode: EpisodeScript, sceneNumber: number) {
  return episode.scenes.find((s) => s.sceneNumber === sceneNumber)?.summary ?? episode.logline;
}

/** Titulky klipu: repliky (a výzva vypravěče) v rozsahu klipu, časy od začátku klipu. */
function clipSubtitles(timeline: EpisodeTimeline, start: number, end: number, characters: Character[], episode: EpisodeScript, input: PlanClipsInput): ClipSubtitle[] {
  const name = (id: string) => {
    const c = characters.find((x) => x.id === id);
    return c ? (c.nickname ?? c.name) : id;
  };
  const cues: ClipSubtitle[] = [];
  for (const sh of timeline.scenes.flatMap((s) => s.shots)) {
    for (const l of sh.lines) {
      const ls = l.start;
      const le = l.start + l.duration;
      if (le <= start || ls >= end) continue;
      cues.push({ start: r3(Math.max(ls, start) - start), end: r3(Math.min(le, end) - start), speaker: name(l.characterId), text: ytText(l.text) });
    }
  }
  if (timeline.outro && timeline.outro.start < end && timeline.outro.start + timeline.outro.duration > start) {
    const outro = episode.audio?.narration.find((n) => n.kind === "outro")?.text ?? narrationTexts(episode, input.world, input.timing?.audio ?? { narration: { intro: false, outro: true, introTemplate: "", outroTemplate: "{question}" } }).outro;
    if (outro) {
      cues.push({
        start: r3(Math.max(timeline.outro.start, start) - start),
        end: r3(Math.min(timeline.outro.start + timeline.outro.duration, end) - start),
        speaker: input.world.series.narrator?.name ?? "Vypravěč",
        text: truncate(ytText(outro), 160),
      });
    }
  }
  return cues;
}
