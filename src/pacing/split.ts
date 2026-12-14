import { cleanTextForTts, type AudioConfig } from "../audio";
import type { Character, DialogueLine, EpisodeScript, Scene, Shot, ShotType } from "../domain";
import { expressionForEmotion } from "../visual/expressions";
import type { PacingConfig } from "./config";
import { estimateShotSec, estimateSpeechSec } from "./estimate";

/*
 * Automatické dělení dlouhých replik a záběrů (před namluvením):
 *
 *  1. replika delší než autoSplit.maxLineSec → několik kratších replik téže postavy
 *     (dělí se podle vět, pak čárek/pomlček, nakonec podle slov),
 *  2. záběr s dialogem delší než autoSplit.maxShotSec (nebo s víc replikami než maxLinesPerShot)
 *     → několik navazujících záběrů. Každý další záběr mění úhel kamery (detail / přes rameno /
 *     polocelek / celek), střídá rozestavení postav (zrcadlí pořadí → postavy si vymění strany)
 *     a posluchačům dává reakci (jiný výraz), aby obraz po celou dobu žil,
 *  3. dlouhý záběr bez dialogu → víc kratších záběrů se střídáním celek / detail.
 *
 * Funkce je čistá: vrací nový díl a seznam změn. Díl s audiem nedělí (časová osa by přestala sedět).
 */

export interface AutoSplitResult {
  episode: EpisodeScript;
  splitLines: number;
  addedShots: number;
  changes: string[];
}

export interface AutoSplitOptions {
  config: PacingConfig;
  audio: Pick<AudioConfig, "timeline">;
  characters: Character[];
}

const VARIANTS_GROUP: ShotType[] = ["close-up", "over-the-shoulder", "medium", "close-up", "wide"];
const VARIANTS_SOLO: ShotType[] = ["close-up", "medium", "close-up", "wide"];
const SILENT_VARIANTS: ShotType[] = ["close-up", "wide", "insert", "medium"];
const SHOT_LABEL: Partial<Record<ShotType, string>> = {
  "close-up": "detail",
  "over-the-shoulder": "přes rameno",
  medium: "polocelek",
  wide: "celek",
  insert: "vložený detail",
  "extreme-close-up": "velký detail",
};

/** Reakce posluchače podle emoce mluvčího – posluchač tak v dalším záběru změní výraz. */
const REACTION: Record<string, string> = {
  happy: "pobavený úsměv",
  talking: "zaujetí",
  angry: "nejistota",
  worried: "obavy",
  surprised: "překvapení",
  sad: "lítost",
  tired: "unavené zamyšlení",
};
const NEUTRAL_REACTIONS = ["zamyšlení", "překvapení", "úsměv", "nejistota"];

const r1 = (n: number) => Math.round(n * 10) / 10;

export function autoSplitEpisode(episode: EpisodeScript, opts: AutoSplitOptions): AutoSplitResult {
  if (episode.audio) return { episode, splitLines: 0, addedShots: 0, changes: ["Díl už má audio – automatické dělení se nepoužilo (nejdřív `pacing --fix`, které audio zahodí)."] };
  const { config, characters } = opts;
  const a = config.autoSplit;
  const est = { charsPerSecond: config.charsPerSecond, audio: opts.audio, characters };
  const speed = (id: string) => characters.find((c) => c.id === id)?.voice.speed ?? 1;
  const name = (id: string) => {
    const c = characters.find((x) => x.id === id);
    return c ? (c.nickname ?? c.name.split(" ")[0]!) : id;
  };
  const changes: string[] = [];
  let splitLines = 0;
  let addedShots = 0;

  const scenes: Scene[] = episode.scenes.map((scene) => {
    const out: Shot[] = [];
    for (const original of scene.shots) {
      // 1. dlouhé repliky → kratší
      const dialogue: DialogueLine[] = [];
      for (const line of original.dialogue) {
        const sec = estimateSpeechSec(line.text, config.charsPerSecond, speed(line.characterId));
        if (sec <= a.maxLineSec) {
          dialogue.push(line);
          continue;
        }
        const maxChars = Math.max(12, Math.floor((a.maxLineSec - 0.25) * config.charsPerSecond * speed(line.characterId)));
        const parts = splitText(line.text, maxChars);
        if (parts.length < 2) {
          dialogue.push(line);
          continue;
        }
        splitLines += 1;
        changes.push(`Scéna ${scene.sceneNumber}, záběr ${original.shotNumber}: replika ${name(line.characterId)} (${r1(sec)} s) rozdělena na ${parts.length} části.`);
        parts.forEach((text, i) => dialogue.push({ ...line, text, delivery: i === 0 ? line.delivery : `navazuje – ${line.delivery}` }));
      }
      const shot: Shot = { ...original, dialogue };

      // 2./3. dlouhé záběry → víc záběrů
      const pieces = dialogue.length ? splitDialogueShot(shot, a, est) : splitSilentShot(shot, a.maxShotSec);
      if (pieces.length > 1) {
        addedShots += pieces.length - 1;
        const what = pieces.map((p) => SHOT_LABEL[p.shotType] ?? p.shotType).join(" → ");
        changes.push(`Scéna ${scene.sceneNumber}, záběr ${original.shotNumber}: rozdělen na ${pieces.length} záběry (${what}).`);
      }
      out.push(...pieces.map((p, i) => (i === 0 ? p : decorate(p, i, shot, name))));
    }
    return { ...scene, shots: out.map((s, i) => ({ ...s, shotNumber: i + 1 })) };
  });

  const updated: EpisodeScript = {
    ...episode,
    scenes,
    estimatedDurationSec: Math.round(scenes.flatMap((s) => s.shots).reduce((sum, s) => sum + estimateShotSec(s, est), 0)),
  };
  return { episode: updated, splitLines, addedShots, changes };
}

/** Rozdělí záběr s dialogem na skupiny replik; každá další skupina dostane jiný úhel. */
function splitDialogueShot(shot: Shot, a: PacingConfig["autoSplit"], est: Parameters<typeof estimateShotSec>[1]): Shot[] {
  const total = estimateShotSec(shot, est);
  if (total <= a.maxShotSec && shot.dialogue.length <= a.maxLinesPerShot) return [{ ...shot, durationSec: shotSecOf(shot, est) }];
  const groups: DialogueLine[][] = [];
  let current: DialogueLine[] = [];
  for (const line of shot.dialogue) {
    const candidate = [...current, line];
    const sec = estimateShotSec({ durationSec: 0, dialogue: candidate }, est);
    if (current.length && (sec > a.maxShotSec || candidate.length > a.maxLinesPerShot)) {
      groups.push(current);
      current = [line];
    } else {
      current = candidate;
    }
  }
  if (current.length) groups.push(current);
  if (groups.length < 2) return [{ ...shot, durationSec: shotSecOf(shot, est) }];

  const cast = [...new Set([...shot.characters, ...shot.dialogue.map((d) => d.characterId)])];
  const variants = cast.length >= 2 ? VARIANTS_GROUP : VARIANTS_SOLO;
  let prevType = shot.shotType;
  let k = 0;
  return groups.map((dialogue, gi) => {
    let shotType = shot.shotType;
    if (gi > 0) {
      do shotType = variants[k++ % variants.length]!;
      while (shotType === prevType);
    }
    prevType = shotType;
    const piece: Shot = { ...shot, shotType, dialogue, durationSec: 0 };
    piece.durationSec = shotSecOf(piece, est);
    return piece;
  });
}

function splitSilentShot(shot: Shot, maxShotSec: number): Shot[] {
  if (shot.durationSec <= maxShotSec || maxShotSec <= 0) return [shot];
  const n = Math.ceil(shot.durationSec / maxShotSec);
  const each = Math.max(1, Math.round((shot.durationSec / n) * 10) / 10);
  let prevType = shot.shotType;
  let k = 0;
  return Array.from({ length: n }, (_, i) => {
    let shotType = shot.shotType;
    if (i > 0) {
      do shotType = SILENT_VARIANTS[k++ % SILENT_VARIANTS.length]!;
      while (shotType === prevType);
    }
    prevType = shotType;
    return { ...shot, shotType, durationSec: each };
  });
}

const shotSecOf = (shot: Shot, est: Parameters<typeof estimateShotSec>[1]) => Math.min(60, Math.max(1, Math.round(estimateShotSec(shot, est) * 10) / 10));

/** Další díl rozděleného záběru: zrcadlí rozestavení, posluchačům dá reakci, popíše střih. */
function decorate(piece: Shot, index: number, original: Shot, name: (id: string) => string): Shot {
  const speakers = [...new Set(piece.dialogue.map((d) => d.characterId))];
  const main = speakers[0] ?? original.characters[0] ?? null;
  const cast = [...new Set([...original.characters, ...piece.dialogue.map((d) => d.characterId)])];
  // Každý druhý záběr zrcadlí pořadí postav → postavy si vymění strany obrazu.
  const characters = index % 2 === 1 ? [...cast].reverse() : cast;
  const listeners = cast.filter((id) => !speakers.includes(id));
  const lead = piece.dialogue[0];
  const reaction = lead ? (REACTION[expressionForEmotion(lead.emotion)] ?? NEUTRAL_REACTIONS[index % NEUTRAL_REACTIONS.length]!) : NEUTRAL_REACTIONS[index % NEUTRAL_REACTIONS.length]!;
  const emotions = [
    ...piece.dialogue.map((d) => ({ characterId: d.characterId, emotion: d.emotion })),
    ...listeners.map((id) => ({ characterId: id, emotion: reaction })),
  ];
  const label = SHOT_LABEL[piece.shotType] ?? piece.shotType;
  const action = piece.dialogue.length
    ? `${main ? name(main) : "Postava"} pokračuje${listeners.length ? `, ${listeners.map(name).join(" a ")} reaguje (${reaction})` : ""}. ${shortAction(original.action)}`
    : `${shortAction(original.action)} (pokračování, ${label})`;
  return {
    ...piece,
    characters,
    emotions,
    action: action.trim(),
    soundNotes: original.soundNotes ? `Navazuje: ${shortAction(original.soundNotes)}` : "",
    visualNotes: `Střih (kontrola tempa): ${label}${main ? ` na ${name(main)}` : ""}${index % 2 === 1 ? ", postavy zrcadlově" : ""}. ${shortAction(original.visualNotes)}`.trim(),
  };
}

const shortAction = (s: string) => {
  const t = s.trim();
  return t.length > 90 ? `${t.slice(0, 89).trimEnd()}…` : t;
};

/**
 * Rozdělí text repliky na části do `maxChars` znaků: nejdřív podle vět, pak podle čárek,
 * středníků a pomlček, nakonec podle slov. Scénické poznámky v závorkách zůstanou u své části.
 */
export function splitText(text: string, maxChars: number): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (cleanTextForTts(clean).length <= maxChars) return [clean];
  const sentences = clean.match(/[^.!?…]+(?:[.!?…]+["“”»]?|$)/g)?.map((s) => s.trim()).filter(Boolean) ?? [clean];
  const units = sentences.flatMap((s) => (cleanTextForTts(s).length <= maxChars ? [s] : splitClauses(s, maxChars)));
  // Poskládej jednotky zpět, dokud se vejdou.
  const parts: string[] = [];
  for (const u of units) {
    const last = parts.at(-1);
    if (last !== undefined && cleanTextForTts(`${last} ${u}`).length <= maxChars) parts[parts.length - 1] = `${last} ${u}`;
    else parts.push(u);
  }
  return parts.filter((p) => cleanTextForTts(p).length > 0);
}

function splitClauses(sentence: string, maxChars: number): string[] {
  const clauses = sentence.split(/(?<=[,;:])\s+|\s+(?=[–—-]\s)/).map((s) => s.trim()).filter(Boolean);
  return clauses.flatMap((c) => (cleanTextForTts(c).length <= maxChars ? [c] : splitWords(c, maxChars)));
}

function splitWords(text: string, maxChars: number): string[] {
  const words = text.split(" ");
  const out: string[] = [];
  let cur = "";
  for (const w of words) {
    if (cur && cleanTextForTts(`${cur} ${w}`).length > maxChars) {
      out.push(`${cur}…`);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}
