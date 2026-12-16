import { cleanTextForTts } from "../audio/studio";
import type { Character, EpisodeScript, Expression, Scene, Shot, TimeOfDay, WorldState } from "../domain";
import type { VisualConfig } from "./config";
import { expressionForEmotion } from "./expressions";
import { computeLayout, fitFigure, slotWidth, stageSlots, wrapText, type AspectRatio, type FrameLayout } from "./layout";

/*
 * Vizuální plán dílu – ČISTÁ funkce nad scénářem s časovou osou ze zvukového studia (krok 3).
 * Neřeší obrázky ani video, jen CO má být v každém okamžiku vidět:
 *
 *   segment (úvod | scéna | výzva k hlasování)  = přesně startTimeSeconds…+durationSeconds ze scénáře
 *   ├─ pozadí (lokace + denní doba)
 *   ├─ pohyb kamery po celou dobu segmentu (nájezd, odjezd, posun)
 *   ├─ stavy: kdo je na scéně, kde stojí (vlevo/uprostřed/vpravo), jaký má výraz, kdo právě mluví
 *   ├─ titulky synchronizované s replikami
 *   └─ tabule (rozhodnutí komunity, kasa, milník, hlasování) a popisek lokace
 */

export type Position = "left" | "center" | "right";
export type CameraMoveType = "static" | "push-in" | "pull-out" | "pan-left" | "pan-right";
export type Framing = "empty" | "wide" | "medium" | "close-up" | "over-the-shoulder";

export interface CameraMove {
  type: CameraMoveType;
  /** Přiblížení na začátku a konci segmentu (1 = celý obraz). */
  fromZoom: number;
  toZoom: number;
  /** Střed záběru jako podíl šířky/výšky obrazu (0,5 = střed). */
  fromX: number;
  toX: number;
  y: number;
  /** Střihové přiblížení („punch-in“) na emotivní repliky – časy od začátku segmentu (s). */
  punches?: { start: number; end: number; zoom: number }[];
}

export interface CharacterOnStage {
  characterId: string;
  name: string;
  position: Position;
  /** Střed postavy (podíl šířky obrazu). */
  x: number;
  /** Výška postavy jako podíl výšky obrazu (včetně heightScale a zvětšení mluvčího). */
  height: number;
  /** Zarovnání: „ground“ = stojí na zemi, „bust“ = detail (hlava nahoře, nohy mimo obraz). */
  anchor: "ground" | "bust";
  /** Horní okraj obrázku postavy (podíl výšky obrazu) – spočítá rozložení podle poměru stran. */
  top: number;
  expression: Expression;
  emotion: string | null;
  speaking: boolean;
  opacity: number;
}

export interface VisualState {
  id: string;
  start: number;
  end: number;
  sceneNumber: number | null;
  shotNumber: number | null;
  framing: Framing;
  speakerId: string | null;
  lineIndex: number | null;
  characters: CharacterOnStage[];
}

export interface SubtitleCue {
  id: string;
  start: number;
  end: number;
  speaker: string | null;
  text: string;
  /** Text zalomený do řádků pro vypálení do obrazu. */
  lines: string[];
}

export type BoardKind = "title" | "decision" | "treasury" | "milestone" | "vote" | "promo";
export interface BoardRow {
  label: string;
  value?: string;
  tone?: "ok" | "warn" | "muted" | "accent";
}
export interface Board {
  id: string;
  kind: BoardKind;
  layout: "corner" | "full";
  start: number;
  end: number;
  title: string;
  subtitle?: string;
  rows: BoardRow[];
}

export interface Caption {
  text: string;
  start: number;
  end: number;
}

export interface BackgroundLayer {
  kind: "location" | "title";
  locationId: string | null;
  label: string;
  timeOfDay: TimeOfDay | null;
  /** Tónování základního pozadí podle denní doby (když chybí varianta pro danou dobu). */
  tint: { color: string; opacity: number } | null;
}

export interface SegmentPlan {
  id: string;
  kind: "intro" | "scene" | "outro";
  sceneNumber: number | null;
  label: string;
  startTimeSeconds: number;
  durationSeconds: number;
  endTimeSeconds: number;
  background: BackgroundLayer;
  camera: CameraMove;
  states: VisualState[];
  subtitles: SubtitleCue[];
  boards: Board[];
  caption: Caption | null;
  /** stingerIn/Out = přechod pruhem v klubových barvách místo stmívačky (na začátku / na konci segmentu). */
  transition: { fadeInSec: number; fadeOutSec: number; stingerIn?: boolean; stingerOut?: boolean };
}

export interface EpisodeVisualPlan {
  version: 1;
  episodeId: string;
  /** Poměr stran, pro který je plán spočítaný (rozmístění postav, titulků a tabulí). */
  aspect: AspectRatio;
  title: string;
  totalDurationSeconds: number;
  segments: SegmentPlan[];
  warnings: string[];
}

export interface PlanInput {
  episode: EpisodeScript;
  world: WorldState;
  characters: Character[];
  config: VisualConfig;
  /** Poměr stran (výchozí 16:9). */
  aspect?: AspectRatio;
}

/** Board bez časování – čas mu přidělí segment, do kterého patří. */
type BoardSpec = Omit<Board, "start" | "end">;

export interface SceneContext extends PlanInput {
  start: number;
  end: number;
  /** Tabule, které se mají ve scéně ukázat (rozhodnutí, kasa, milník…). */
  boards: BoardSpec[];
  warnings: string[];
  /** Rozložení snímku; bez něj se spočítá z `aspect` (výchozí 16:9). */
  layout?: FrameLayout;
}
type SceneCtx = SceneContext & { layout: FrameLayout };

const r3 = (n: number) => Math.round(n * 1000) / 1000;

// ── celý díl ─────────────────────────────────────────────────────────────────

export function buildEpisodeVisualPlan(input: PlanInput): EpisodeVisualPlan {
  const { episode, config } = input;
  const audio = episode.audio;
  if (!audio) throw new Error(`Díl ${episode.id} nemá audio – vizuální plán potřebuje časovou osu ze zvukového studia.`);
  for (const s of episode.scenes) {
    if (s.startTimeSeconds === undefined || s.durationSeconds === undefined) {
      throw new Error(`Scéna ${s.sceneNumber} nemá časování – přegeneruj audio.`);
    }
  }
  const warnings: string[] = [];
  const aspect = input.aspect ?? "16:9";
  const layout = computeLayout(aspect, config);
  const total = audio.totalDurationSeconds;
  const fade = config.transitions.fadeSec;
  const scenes = [...episode.scenes].sort((a, b) => a.startTimeSeconds! - b.startTimeSeconds!);
  const sceneBoards = planSceneBoards(input, scenes);
  const segments: SegmentPlan[] = [];

  const firstStart = scenes[0]!.startTimeSeconds!;
  if (firstStart > 0) segments.push(introSegment(input, layout, 0, firstStart));

  scenes.forEach((scene, i) => {
    const start = scene.startTimeSeconds!;
    // Konec = začátek další scény → segmenty na sebe navazují bez mezer i po zaokrouhlení na ms.
    const end = scenes[i + 1]?.startTimeSeconds ?? r3(start + scene.durationSeconds!);
    segments.push(buildSceneVisualPlan(scene, { ...input, start, end, boards: sceneBoards.get(scene.sceneNumber) ?? [], warnings, layout }));
  });

  const lastEnd = segments.at(-1)!.endTimeSeconds;
  if (total > lastEnd + 0.01) segments.push(outroSegment(input, layout, lastEnd, total));
  else segments.at(-1)!.endTimeSeconds = total;

  const stinger = config.transitions.stinger;
  segments.forEach((seg, i) => {
    const f = Math.min(fade, seg.durationSeconds / 4);
    const stingerIn = stinger && i > 0 && seg.durationSeconds > config.transitions.stingerSec * 2;
    const stingerOut = stinger && i < segments.length - 1 && seg.durationSeconds > config.transitions.stingerSec * 2;
    // Mezi segmenty přejede pruh (stinger) → bez stmívačky; úplný začátek a konec dílu se dál prolínají.
    seg.transition = { fadeInSec: stingerIn ? 0 : f, fadeOutSec: stingerOut ? 0 : f, stingerIn, stingerOut };
  });
  // Stinger musí být na obou stranách hranice, jinak by byl useknutý.
  segments.forEach((seg, i) => {
    const next = segments[i + 1];
    if (next && seg.transition.stingerOut !== next.transition.stingerIn) {
      seg.transition.stingerOut = next.transition.stingerIn = false;
      seg.transition.fadeOutSec = Math.min(fade, seg.durationSeconds / 4);
      next.transition.fadeInSec = Math.min(fade, next.durationSeconds / 4);
    }
  });
  return { version: 1, episodeId: episode.id, aspect, title: episode.title, totalDurationSeconds: total, segments, warnings };
}

// ── jedna scéna ──────────────────────────────────────────────────────────────

/**
 * Vizuální plán scény: pozadí, postavy (pozice, výraz, kdo mluví), tabule, pohyb kamery
 * po celou dobu `durationSeconds` scény a titulky synchronizované s délkou replik.
 */
export function buildSceneVisualPlan(scene: Scene, context: SceneContext): SegmentPlan {
  const ctx: SceneCtx = { ...context, layout: context.layout ?? computeLayout(context.aspect ?? "16:9", context.config) };
  const { world, config } = ctx;
  const location = world.locations.find((l) => l.id === scene.locationId);
  if (!location) ctx.warnings.push(`Scéna ${scene.sceneNumber}: neznámá lokace „${scene.locationId}“.`);
  const hasVariant = Boolean(location?.visual.variants[scene.timeOfDay]);
  const start = ctx.start;
  const end = ctx.end;

  const states: VisualState[] = [];
  for (const shot of scene.shots) states.push(...shotStates(scene, shot, ctx));
  // Záběry pokrývají celou scénu – první začíná se scénou, poslední končí s ní.
  if (states.length) {
    states[0]!.start = start;
    states.at(-1)!.end = end;
  }

  const boardEnd = Math.min(start + config.boards.sceneBoardSec, end - 0.3);
  const boards: Board[] = ctx.boards.map((b, i) => ({ ...b, id: `${b.id}`, start: r3(start + 0.5 + i * 0.3), end: r3(boardEnd) }));
  const locationName = location?.name ?? scene.locationId;

  return {
    id: `scene-${pad(scene.sceneNumber)}`,
    kind: "scene",
    sceneNumber: scene.sceneNumber,
    label: `Scéna ${scene.sceneNumber} · ${locationName}`,
    startTimeSeconds: start,
    durationSeconds: r3(end - start),
    endTimeSeconds: end,
    background: {
      kind: "location",
      locationId: scene.locationId,
      label: locationName,
      timeOfDay: scene.timeOfDay,
      tint: hasVariant ? null : TINT[scene.timeOfDay],
    },
    camera: { ...cameraFor(scene, config), punches: punchesFor(scene, start, end, config) },
    states,
    subtitles: sceneSubtitles(scene, ctx, end),
    boards: boards.filter((b) => b.end > b.start),
    caption: { text: `${locationName} · ${TIME_LABEL[scene.timeOfDay]}`, start, end: r3(Math.min(start + 3, end)) },
    transition: { fadeInSec: config.transitions.fadeSec, fadeOutSec: config.transitions.fadeSec },
  };
}

const TINT: Record<TimeOfDay, { color: string; opacity: number } | null> = {
  morning: { color: "#ffd8a8", opacity: 0.12 },
  day: null,
  evening: { color: "#ff7b29", opacity: 0.18 },
  night: { color: "#0b1d51", opacity: 0.22 },
};
const TIME_LABEL: Record<TimeOfDay, string> = { morning: "ráno", day: "den", evening: "večer", night: "noc" };

/** Kamera: podle vizuálních poznámek („nájezd“, „posun“…), jinak se pohyby střídají, aby díl nepůsobil staticky. */
export function cameraFor(scene: Scene, config: VisualConfig): CameraMove {
  const notes = `${scene.shots[0]?.visualNotes ?? ""} ${scene.summary}`.toLowerCase();
  const { maxZoom, panZoom } = config.camera;
  let type: CameraMoveType;
  if (/(nájezd|přibl|zoom|detail)/.test(notes)) type = "push-in";
  else if (/(odjezd|oddál|odhal)/.test(notes)) type = "pull-out";
  else if (/(posun|švenk|napříč|panoram|jízda)/.test(notes)) type = scene.sceneNumber % 2 ? "pan-right" : "pan-left";
  else type = (["push-in", "pan-right", "pull-out", "pan-left"] as const)[(scene.sceneNumber - 1) % 4]!;
  return cameraMove(type, maxZoom, panZoom);
}

const PUNCH_EMOTION = /nadšen|vztek|zlob|šok|překvap|panik|zděš|křik|triumf|nevěř|rozčil|naštv|výbuch|strach|hrůz|drama|odhodl/i;

/**
 * Punch-in: na emotivní replice (silná emoce nebo vykřičník) střih do bližšího záběru – drží pozornost
 * jako ruční střih na YouTube. Ne u detailů (už jsou blízko) a ne častěji než jednou za `punchInGapSec`.
 */
export function punchesFor(scene: Scene, start: number, end: number, config: VisualConfig): NonNullable<CameraMove["punches"]> {
  const zoom = config.camera.punchInZoom ?? 1;
  if (zoom <= 1.001) return [];
  const gap = config.camera.punchInGapSec ?? 7;
  const out: NonNullable<CameraMove["punches"]> = [];
  let lastEnd = Number.NEGATIVE_INFINITY;
  for (const shot of scene.shots) {
    if (framingFor(shot, 1) === "close-up") continue;
    for (const d of shot.dialogue) {
      if (d.startTimeSeconds === undefined || d.durationSeconds === undefined) continue;
      if (!PUNCH_EMOTION.test(d.emotion) && !/!\s*$/.test(d.text)) continue;
      const s = Math.max(start, d.startTimeSeconds);
      const e = Math.min(end, d.startTimeSeconds + d.durationSeconds);
      if (e - s < 0.6 || s - lastEnd < gap) continue;
      out.push({ start: r3(s - start), end: r3(e - start), zoom });
      lastEnd = e;
    }
  }
  return out;
}

export function cameraMove(type: CameraMoveType, maxZoom: number, panZoom: number): CameraMove {
  switch (type) {
    case "push-in":
      return { type, fromZoom: 1, toZoom: maxZoom, fromX: 0.5, toX: 0.5, y: 0.45 };
    case "pull-out":
      return { type, fromZoom: maxZoom, toZoom: 1, fromX: 0.5, toX: 0.5, y: 0.45 };
    case "pan-right":
      return { type, fromZoom: panZoom, toZoom: panZoom, fromX: 0, toX: 1, y: 0.5 };
    case "pan-left":
      return { type, fromZoom: panZoom, toZoom: panZoom, fromX: 1, toX: 0, y: 0.5 };
    default:
      return { type: "static", fromZoom: 1, toZoom: 1, fromX: 0.5, toX: 0.5, y: 0.5 };
  }
}

// ── stavy záběru: kdo je vidět a kdo mluví ──────────────────────────────────

interface Interval {
  start: number;
  end: number;
  speakerId: string | null;
  lineIndex: number | null;
  emotion: string | null;
}

function shotStates(scene: Scene, shot: Shot, ctx: SceneCtx): VisualState[] {
  const { config } = ctx;
  const start = shot.startTimeSeconds ?? ctx.start;
  const end = shot.endTimeSeconds ?? ctx.end;
  const cast = unique([...shot.characters, ...shot.dialogue.map((d) => d.characterId)]);
  const framing = framingFor(shot, cast.length);

  // Intervaly: repliky + ticho mezi nimi. Krátké pauzy (< mergeGapSec) zvýraznění nepřeruší.
  const lines = shot.dialogue
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => d.startTimeSeconds !== undefined && d.durationSeconds !== undefined)
    .sort((a, b) => a.d.startTimeSeconds! - b.d.startTimeSeconds!);
  const intervals: Interval[] = [];
  let cursor = start;
  for (const { d, i } of lines) {
    const ls = d.startTimeSeconds!;
    const le = r3(ls + d.durationSeconds!);
    const prev = intervals.at(-1);
    if (ls - cursor >= config.characters.mergeGapSec) intervals.push({ start: cursor, end: ls, speakerId: null, lineIndex: null, emotion: null });
    else if (prev) prev.end = ls;
    intervals.push({ start: intervals.length ? ls : start, end: le, speakerId: d.characterId, lineIndex: i, emotion: d.emotion });
    cursor = le;
  }
  if (end - cursor >= config.characters.mergeGapSec || !intervals.length) intervals.push({ start: cursor, end, speakerId: null, lineIndex: null, emotion: null });
  else intervals.at(-1)!.end = end;

  return intervals
    .filter((iv) => iv.end - iv.start > 0.0005)
    .map((iv, k) => ({
      id: `s${pad(scene.sceneNumber)}-sh${pad(shot.shotNumber)}-${pad(k + 1)}`,
      start: r3(iv.start),
      end: r3(iv.end),
      sceneNumber: scene.sceneNumber,
      shotNumber: shot.shotNumber,
      framing,
      speakerId: iv.speakerId,
      lineIndex: iv.lineIndex,
      characters: stage(cast, framing, shot, iv, ctx),
    }));
}

export function framingFor(shot: Pick<Shot, "shotType">, castSize: number): Framing {
  if (castSize === 0) return "empty";
  switch (shot.shotType) {
    case "establishing":
    case "wide":
      return "wide";
    case "close-up":
    case "extreme-close-up":
    case "insert":
      return "close-up";
    case "over-the-shoulder":
      return castSize >= 2 ? "over-the-shoulder" : "medium";
    default:
      return "medium";
  }
}

const positionOf = (x: number): Position => (x < 0.4 ? "left" : x > 0.6 ? "right" : "center");

function stage(cast: string[], framing: Framing, shot: Shot, iv: Interval, ctx: SceneCtx): CharacterOnStage[] {
  const { config, layout } = ctx;
  const c = config.characters;
  const h = layout.stage.heights;
  const emotionOf = (id: string) => (id === iv.speakerId ? iv.emotion : (shot.emotions.filter((e) => e.characterId === id).at(-1)?.emotion ?? null));
  const someoneSpeaks = iv.speakerId !== null;
  // Místo na jednu postavu (aby se obličeje nepřekrývaly) – podle počtu postav v záběru.
  const slot = slotWidth(layout, Math.max(1, cast.length));
  const make = (id: string, x: number, baseHeight: number, anchor: CharacterOnStage["anchor"], extra: Partial<CharacterOnStage> = {}, slotW = slot): CharacterOnStage => {
    const ch = ctx.characters.find((cc) => cc.id === id);
    if (!ch && !ctx.warnings.some((w) => w.includes(`„${id}“`))) ctx.warnings.push(`Postava „${id}“ není v seznamu postav – nakreslí se obecná postava.`);
    const speaking = id === iv.speakerId;
    const emotion = emotionOf(id);
    const fig = fitFigure(layout, { x, height: baseHeight * (ch?.visual.heightScale ?? 1) * (speaking ? c.speakerScale : 1), anchor }, slotW);
    return {
      characterId: id,
      name: ch ? (ch.nickname ?? ch.name) : id,
      position: positionOf(fig.x),
      x: fig.x,
      height: fig.height,
      top: fig.top,
      anchor,
      expression: speaking ? "talking" : expressionForEmotion(emotion),
      emotion,
      speaking,
      opacity: !someoneSpeaks || speaking ? 1 : c.dimOthers,
      ...extra,
    };
  };

  switch (framing) {
    case "empty":
      return [];
    case "close-up": {
      // Detail: jen jedna postava – kdo mluví, jinak první v záběru.
      const id = iv.speakerId && cast.includes(iv.speakerId) ? iv.speakerId : cast[0]!;
      return [make(id, layout.stage.centerX, h.closeUp, "bust", {}, layout.stage.faceX1 - layout.stage.faceX0)];
    }
    case "over-the-shoulder": {
      // Přes rameno: v popředí u kraje je posluchač (ztlumený), naproti postava, která v záběru mluví první.
      const mainSpeaker = shot.dialogue[0]?.characterId;
      const front = cast.find((id) => id !== mainSpeaker) ?? cast[0]!;
      const rest = cast.filter((id) => id !== front);
      const [b0, b1] = layout.stage.otsBackX;
      const backSlot = rest.length > 1 ? (b1 - b0) / (rest.length - 1) : slot * 2;
      const back = rest.map((id, i) => make(id, rest.length === 1 ? 0.66 : b0 + ((b1 - b0) * i) / Math.max(1, rest.length - 1), h.medium, "ground", {}, backSlot));
      return [...back, make(front!, layout.stage.otsFrontX, h.closeUp, "bust", { opacity: front === iv.speakerId ? 0.95 : 0.7 }, slot * 2)];
    }
    default: {
      const base = framing === "wide" ? h.wide : h.medium;
      return stageSlots(layout, cast.length).map((x, i) => make(cast[i]!, x, base, "ground"));
    }
  }
}

// ── titulky ──────────────────────────────────────────────────────────────────

function sceneSubtitles(scene: Scene, ctx: SceneCtx, sceneEnd: number): SubtitleCue[] {
  const raw: { start: number; end: number; speaker: string | null; text: string; id: string }[] = [];
  for (const shot of scene.shots) {
    shot.dialogue.forEach((d, i) => {
      if (d.startTimeSeconds === undefined || d.durationSeconds === undefined) return;
      const ch = ctx.characters.find((c) => c.id === d.characterId);
      raw.push({
        id: `s${pad(scene.sceneNumber)}-sh${pad(shot.shotNumber)}-l${pad(i + 1)}`,
        start: d.startTimeSeconds,
        end: d.startTimeSeconds + d.durationSeconds,
        speaker: ch ? (ch.nickname ?? ch.name) : d.characterId,
        text: cleanTextForTts(d.text),
      });
    });
  }
  return subtitleCues(raw, subtitleOpts(ctx.config, ctx.layout), sceneEnd);
}

/**
 * Z replik udělá titulky: zalomí text na řádky a dlouhé repliky rozdělí na víc titulků
 * (čas se dělí podle počtu znaků). Titulek drží `holdSec` po konci repliky, ale nepřekryje další.
 */
export function subtitleCues(
  raw: { start: number; end: number; speaker: string | null; text: string; id: string }[],
  opts: { maxCharsPerLine: number; maxLines: number; holdSec: number },
  limit: number,
): SubtitleCue[] {
  const { maxCharsPerLine, maxLines, holdSec } = opts;
  const sorted = [...raw].filter((r) => r.text).sort((a, b) => a.start - b.start);
  const cues: SubtitleCue[] = [];
  sorted.forEach((r, idx) => {
    const lines = wrapText(r.text, maxCharsPerLine);
    const chunks: string[][] = [];
    for (let i = 0; i < lines.length; i += maxLines) chunks.push(lines.slice(i, i + maxLines));
    const totalChars = chunks.reduce((s, ch) => s + ch.join(" ").length, 0);
    const nextStart = sorted[idx + 1]?.start ?? limit;
    const end = Math.min(r.end + holdSec, nextStart, limit);
    let t = r.start;
    chunks.forEach((chunk, k) => {
      const share = chunk.join(" ").length / totalChars;
      const last = k === chunks.length - 1;
      const cueEnd = last ? end : t + (r.end - r.start) * share;
      cues.push({ id: chunks.length > 1 ? `${r.id}-${k + 1}` : r.id, start: r3(t), end: r3(cueEnd), speaker: r.speaker, text: chunk.join(" "), lines: chunk });
      t = cueEnd;
    });
  });
  return cues;
}

/** Titulky pro daný formát: na výšku jsou řádky kratší. */
export const subtitleOpts = (config: VisualConfig, layout: FrameLayout) => ({ ...config.subtitles, maxCharsPerLine: layout.subtitle.maxCharsPerLine });

// ── úvod, výzva, tabule ─────────────────────────────────────────────────────

/**
 * Úvodní karta jako náhledovka: pod velkým nápisem stojí na ledě parta dílu (kdo mluví nejčastěji),
 * jeden z nich vyjeveně, ostatní s úsměvem.
 */
export function titleLineup(input: Pick<PlanInput, "episode" | "characters">, layout: FrameLayout): CharacterOnStage[] {
  const counts = new Map<string, number>();
  for (const sc of input.episode.scenes) for (const sh of sc.shots) for (const l of sh.dialogue) counts.set(l.characterId, (counts.get(l.characterId) ?? 0) + 1);
  const known = input.characters.filter((c) => counts.has(c.id));
  const cast = known.sort((a, b) => (counts.get(b.id) ?? 0) - (counts.get(a.id) ?? 0)).slice(0, 5);
  if (!cast.length) return [];
  // Pořadí na ledě: nejčastější mluvčí doprostřed, ostatní střídavě do stran.
  const order: Character[] = [];
  cast.forEach((c, i) => (i % 2 ? order.unshift(c) : order.push(c)));
  const xs = stageSlots(layout, order.length);
  const slot = slotWidth(layout, order.length);
  const target = layout.aspect === "9:16" ? 0.3 : 0.52;
  return order.map((c, i) => {
    const fig = fitFigure(layout, { x: xs[i]!, height: target * (c.visual.heightScale ?? 1), anchor: "ground" }, slot);
    const expression: Expression = i === Math.floor(order.length / 2) ? "surprised" : "happy";
    return { characterId: c.id, name: c.nickname ?? c.name, position: positionOf(fig.x), x: fig.x, height: fig.height, top: fig.top, anchor: "ground", expression, emotion: null, speaking: false, opacity: 1 };
  });
}

function introSegment(input: PlanInput, layout: FrameLayout, start: number, end: number): SegmentPlan {
  const { episode, world, config } = input;
  const narration = episode.audio!.narration.find((n) => n.kind === "intro");
  return {
    id: "intro",
    kind: "intro",
    sceneNumber: null,
    label: "Úvod",
    startTimeSeconds: start,
    durationSeconds: r3(end - start),
    endTimeSeconds: end,
    background: { kind: "title", locationId: null, label: world.series.title, timeOfDay: null, tint: null },
    camera: cameraMove("push-in", 1 + (config.camera.maxZoom - 1) / 2, config.camera.panZoom),
    states: [{ id: "intro-01", start, end, sceneNumber: null, shotNumber: null, framing: "wide", speakerId: null, lineIndex: null, characters: titleLineup(input, layout) }],
    subtitles: narration ? narrationCues(input, layout, narration, "intro", end) : [],
    boards: [
      {
        id: "title",
        kind: "title",
        layout: "full",
        start,
        end,
        title: world.series.title,
        subtitle: `Díl ${episode.episodeNumber}`,
        // Háček čte vypravěč a běží ve titulcích – na kartě se neopakuje (jen bez vypravěče).
        rows: [{ label: episode.title, tone: "accent" }, ...(narration ? [] : [{ label: episode.hook ?? episode.logline, tone: "muted" as const }])],
      },
    ],
    caption: null,
    transition: { fadeInSec: 0, fadeOutSec: 0 },
  };
}

function outroSegment(input: PlanInput, layout: FrameLayout, start: number, end: number): SegmentPlan {
  const { episode, world } = input;
  const narration = episode.audio!.narration.find((n) => n.kind === "outro");
  const cur = world.treasury.currency;
  // Karta obchodu jen u hlavních dílů a jen když výzvě zbyde aspoň 8 s.
  const promo = episode.format !== "daily_short" && input.config.promo?.rows.length ? input.config.promo : null;
  const promoStart = promo && end - start - promo.sec >= 8 ? r3(end - promo.sec) : end;
  return {
    id: "outro",
    kind: "outro",
    sceneNumber: null,
    label: "Výzva k hlasování",
    startTimeSeconds: start,
    durationSeconds: r3(end - start),
    endTimeSeconds: end,
    background: { kind: "title", locationId: null, label: world.series.title, timeOfDay: null, tint: null },
    camera: cameraMove("static", 1, 1),
    states: [{ id: "outro-01", start, end, sceneNumber: null, shotNumber: null, framing: "empty", speakerId: null, lineIndex: null, characters: [] }],
    subtitles: narration ? narrationCues(input, layout, narration, "outro", end) : [],
    boards: [
      {
        id: "vote",
        kind: "vote",
        layout: "full",
        start,
        end: promoStart,
        title: "Jak to bude dál? Rozhodněte!",
        subtitle: episode.nextVote.question,
        rows: [
          ...episode.nextVote.options.map((o): BoardRow => ({
            label: `${o.id}  ${o.label}`,
            value: o.cost > 0 ? `${o.cost} ${cur}` : "zdarma",
            tone: o.cost > 0 ? "accent" : "ok",
          })),
          // End screen: jasná výzva k akci (komentář = hlas, odběr = další díl).
          { label: "Napište A nebo B do komentářů · odebírejte, ať vám neuteče další díl", tone: "muted" },
        ],
      },
      // Poslední sekundy: obchod a sítě (config/promo.json).
      ...(promo && promoStart < end
        ? [{ id: "promo", kind: "promo" as const, layout: "full" as const, start: promoStart, end, title: promo.heading, subtitle: promo.pitch, rows: promo.rows }]
        : []),
    ],
    caption: null,
    transition: { fadeInSec: 0, fadeOutSec: 0 },
  };
}

function narrationCues(input: PlanInput, layout: FrameLayout, n: { text: string; startTimeSeconds: number; durationSeconds: number }, kind: string, limit: number) {
  const name = input.world.series.narrator.name;
  return subtitleCues([{ id: `narration-${kind}`, start: n.startTimeSeconds, end: n.startTimeSeconds + n.durationSeconds, speaker: name, text: n.text }], subtitleOpts(input.config, layout), limit);
}

const MONEY = /(kas[aeyu]|peněz|peníz|puk[ůy]|zaplat|rozpoč|dluh|účet|účt|sponzor|cen[auy]\b)/i;

/**
 * Tabule do scén: 1. scéna = rozhodnutí komunity, odemčené milníky v dalších scénách,
 * stav kasy ve scéně, kde se mluví o penězích.
 */
function planSceneBoards(input: PlanInput, scenes: Scene[]): Map<number, BoardSpec[]> {
  const { episode, world } = input;
  const cur = world.treasury.currency;
  const map = new Map<number, BoardSpec[]>();
  const add = (sceneNumber: number, b: BoardSpec) => map.set(sceneNumber, [...(map.get(sceneNumber) ?? []), b]);
  const b = episode.basedOn;
  const decision = world.decisionHistory.find((d) => d.episode === episode.episodeNumber);

  const first = scenes[0]!.sceneNumber;
  add(first, {
    id: "decision",
    kind: "decision",
    layout: "corner",
    title: "Komunita rozhodla",
    rows: [
      { label: `${b.winningOptionId}: ${b.winningLabel}`, tone: "accent" },
      b.outcome === "funded" ? { label: "Splněno", value: "✔", tone: "ok" } : { label: `Nouzově: ${b.appliedLabel}`, value: "⚠", tone: "warn" },
      ...(decision ? [{ label: "Z kasy zaplaceno", value: `${decision.spent} / ${decision.cost} ${cur}`, tone: "muted" as const }] : []),
    ],
  });

  const milestones = world.milestones.filter((m) => m.reached && m.reachedAtEpisode === episode.episodeNumber);
  milestones.forEach((m, i) => {
    const scene = scenes[Math.min(i + 1, scenes.length - 1)]!;
    add(scene.sceneNumber, { id: `milestone-${m.id}`, kind: "milestone", layout: "corner", title: "Milník odemčen", rows: [{ label: m.title, tone: "ok" }, { label: m.description, tone: "muted" }] });
  });

  const balance = [...world.treasury.ledger].reverse().find((e) => e.episode !== null && e.episode <= episode.episodeNumber)?.balanceAfter ?? world.treasury.balance;
  const moneyScene = scenes.slice(1).find((s) => !map.has(s.sceneNumber) && MONEY.test([s.summary, ...s.shots.flatMap((sh) => [sh.action, ...sh.dialogue.map((d) => d.text)])].join(" ")));
  if (moneyScene) {
    const next = world.milestones.filter((m) => !m.reached && m.threshold !== null).sort((x, y) => x.threshold! - y.threshold!)[0];
    add(moneyScene.sceneNumber, {
      id: "treasury",
      kind: "treasury",
      layout: "corner",
      title: "Klubová kasa",
      rows: [
        { label: "Zůstatek", value: `${balance} ${cur}`, tone: "accent" },
        ...(next ? [{ label: `Další milník: ${next.title}`, value: `${world.treasury.totalRaised} / ${next.threshold}`, tone: "muted" as const }] : []),
      ],
    });
  }
  return map;
}

const pad = (n: number) => String(n).padStart(2, "0");
const unique = <T>(xs: T[]) => [...new Set(xs)];
