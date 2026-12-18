import { ASPECT_RATIOS, type AspectRatio } from "../domain/format";
import type { VisualConfig } from "./config";

/*
 * Rozložení obrazu podle poměru stran – ČISTÉ funkce, žádné obrázky ani soubory.
 *
 *   16:9 (1920×1080) – hlavní díl na YouTube / web: tabule vpravo nahoře, popisek vlevo nahoře,
 *                      titulky dole uprostřed, postavy stojí na zemi přes celou šířku.
 *   9:16 (1080×1920) – krátké díly a upoutávky (Shorts, TikTok, Reels): platformy kreslí přes video
 *                      vlastní rozhraní (nahoře hlavička, vpravo sloupec tlačítek, dole popisek a hudba),
 *                      proto se vše důležité drží v bezpečné zóně uprostřed:
 *
 *        ┌──────────────────────┐ 0
 *        │  rozhraní platformy  │
 *        ├──────────────────┬───┤ 0,10
 *        │ popisek + tabule │   │
 *        ├──────────────────┤ t │ 0,33
 *        │                  │ l │
 *        │  obličeje postav │ a │
 *        │                  │ č │
 *        ├──────────────────┤ í │ 0,64
 *        │     titulky      │ t │
 *        ├──────────────────┴───┤ 0,78
 *        │  rozhraní platformy  │
 *        └──────────────────────┘ 1
 *
 * Všechny souřadnice jsou podíly šířky (x) a výšky (y) snímku, velikost písma je podíl výšky.
 * Stejné výpočty používá kreslení (svg.ts), vizuální plán (plan.ts) i testy – co test ověří,
 * to se také vykreslí.
 */

export { ASPECT_RATIOS, type AspectRatio };
export const isAspectRatio = (v: unknown): v is AspectRatio => ASPECT_RATIOS.includes(v as AspectRatio);
/** Přípona souborů varianty: „9x16“ (episode-9x16.mp4). */
export const aspectSlug = (a: AspectRatio) => a.replace(":", "x");
/** Orientace pro popisky v UI. */
export const aspectLabel = (a: AspectRatio) => (a === "9:16" ? "9:16 na výšku" : "16:9 na šířku");

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Postava v obrázku: poměr šířka/výška a kde je obličej (podíl rozměrů obrázku postavy). */
export const SPRITE_ASPECT = 2 / 3;
export const FACE_BOX: Box = { x0: 0.29, y0: 0.11, x1: 0.71, y1: 0.4 };
/** Mezera mezi obličejem a prvkem rozhraní. */
const MARGIN = 0.01;

export interface TitleCardLayout {
  centerX: number;
  maxWidth: number;
  titleY: number;
  titleSize: number;
  titleStep: number;
  badgeY: number;
  badgeH: number;
  badgeW: number;
  badgeSize: number;
  episodeY: number;
  episodeSize: number;
  episodeStep: number;
  loglineY: number;
  loglineSize: number;
  loglineStep: number;
  loglineLines: number;
  /** Pod touto hranicí jsou titulky komentáře – nic z titulní karty sem nesmí. */
  bottom: number;
}

export interface VoteCardLayout {
  centerX: number;
  maxWidth: number;
  headY: number;
  headSize: number;
  headStep: number;
  questionY: number;
  questionSize: number;
  questionStep: number;
  questionLines: number;
  questionChars: number;
  cardsTop: number;
  cardsBottom: number;
  cardW: number;
  cardMaxH: number;
  gap: number;
  fontSize: number;
  labelLines: number;
  labelChars: number;
}

export interface FrameLayout {
  aspect: AspectRatio;
  /** šířka / výška */
  ratio: number;
  /** Bezpečná zóna: obličeje, titulky, tabule i popisky musí být uvnitř. */
  safe: Box;
  /** Kam kreslí rozhraní platformy (jen 9:16) – nic důležitého tam nepatří. */
  platformUi: { id: string; label: string; box: Box }[];
  /** Místa vyhrazená pro rozhraní dílu (popisek, tabule, titulky) – obličeje do nich nezasahují. */
  reserved: { id: "caption" | "boards" | "subtitles"; box: Box }[];
  stage: {
    centerX: number;
    /** Vodorovný rozsah pro obličeje. */
    faceX0: number;
    faceX1: number;
    /** Kde stojí postavy (spodní okraj obrázku postavy). */
    groundY: number;
    /** Horní okraj obrázku postavy v detailu. */
    bustTop: number;
    heights: { wide: number; medium: number; closeUp: number };
    /** „legacy“ = osvědčené pozice 16:9 (0,3/0,7, 0,2/0,5/0,8…), „even“ = rovnoměrně v bezpečné zóně. */
    spread: "legacy" | "even";
    /** Přes rameno: postava v popředí a postavy naproti. */
    otsFrontX: number;
    otsBackX: [number, number];
  };
  subtitle: { bottom: number; centerX: number; maxWidth: number; fontSize: number; lineHeight: number; maxCharsPerLine: number; maxLines: number };
  caption: { x: number; y: number; fontSize: number; maxWidth: number };
  corner: { x: number; y: number; width: number; fontSize: number; maxHeight: number };
  title: TitleCardLayout;
  vote: VoteCardLayout;
}

// ── výpočet rozložení ───────────────────────────────────────────────────────

export function computeLayout(aspect: AspectRatio, config: VisualConfig): FrameLayout {
  const profile = config.profiles[aspect];
  const ratio = aspect === "9:16" ? 9 / 16 : 16 / 9;
  const heights = {
    wide: profile.characters?.wideHeight ?? config.characters.wideHeight,
    medium: profile.characters?.mediumHeight ?? config.characters.mediumHeight,
    closeUp: profile.characters?.closeUpHeight ?? config.characters.closeUpHeight,
  };
  const fontSize = profile.subtitles?.fontSize ?? config.subtitles.fontSize;
  const maxCharsPerLine = profile.subtitles?.maxCharsPerLine ?? config.subtitles.maxCharsPerLine;
  const maxLines = config.subtitles.maxLines;
  const lineHeight = fontSize * 1.25;
  /** Nejvyšší možný box titulků: maxLines řádků + jméno mluvčího. */
  const subtitleMaxH = (maxLines + 1) * lineHeight + fontSize * 0.7;

  if (aspect === "16:9") {
    const safe = { x0: 0.03, y0: 0.04, x1: 0.97, y1: 0.96 };
    const subtitle = { bottom: 0.95, centerX: 0.5, maxWidth: 0.92, fontSize, lineHeight, maxCharsPerLine, maxLines };
    const caption = { x: 0.03, y: 0.045, fontSize: 0.03, maxWidth: 0.4 };
    const corner = { x: 0.65, y: 0.045, width: 0.32, fontSize: 0.026, maxHeight: 0.23 };
    const subTop = subtitle.bottom - subtitleMaxH;
    return {
      aspect,
      ratio,
      safe,
      platformUi: [],
      reserved: [
        { id: "caption", box: { x0: caption.x, y0: caption.y, x1: caption.x + caption.maxWidth, y1: caption.y + caption.fontSize * 1.9 } },
        { id: "boards", box: { x0: corner.x, y0: corner.y, x1: corner.x + corner.width, y1: corner.y + corner.maxHeight } },
        { id: "subtitles", box: { x0: 0.5 - subtitle.maxWidth / 2, y0: subTop, x1: 0.5 + subtitle.maxWidth / 2, y1: subtitle.bottom } },
      ],
      stage: { centerX: 0.5, faceX0: safe.x0, faceX1: safe.x1, groundY: 0.97, bustTop: 0.08, heights, spread: "legacy", otsFrontX: 0.14, otsBackX: [0.55, 0.85] },
      subtitle,
      caption,
      corner,
      title: {
        centerX: 0.5,
        maxWidth: 0.94,
        titleY: 0.17,
        titleSize: 0.1,
        titleStep: 0.11,
        badgeY: 0.225,
        badgeH: 0.065,
        badgeW: 0.18 / ratio,
        badgeSize: 0.038,
        episodeY: 0.36,
        episodeSize: 0.06,
        episodeStep: 0.065,
        loglineY: 0.44,
        loglineSize: 0.032,
        loglineStep: 0.045,
        loglineLines: 3,
        bottom: subTop - MARGIN,
      },
      vote: {
        centerX: 0.5,
        maxWidth: 0.94,
        headY: 0.16,
        headSize: 0.06,
        headStep: 0.065,
        questionY: 0.235,
        questionSize: 0.038,
        questionStep: 0.05,
        questionLines: 2,
        questionChars: 56,
        cardsTop: 0.33,
        cardsBottom: subTop - MARGIN,
        cardW: 0.62,
        cardMaxH: 0.1,
        gap: 0.025,
        fontSize: 0.034,
        labelLines: 1,
        labelChars: 46,
      },
    };
  }

  // 9:16 – bezpečná zóna mobilních platforem (hlavička nahoře, tlačítka vpravo, popisek dole).
  const safe = { x0: 0.06, y0: 0.1, x1: 0.86, y1: 0.78 };
  const centerX = (safe.x0 + safe.x1) / 2;
  const width = safe.x1 - safe.x0;
  const subtitle = { bottom: 0.77, centerX, maxWidth: width, fontSize, lineHeight, maxCharsPerLine, maxLines };
  const caption = { x: safe.x0, y: 0.105, fontSize: 0.022, maxWidth: width };
  const corner = { x: safe.x0, y: 0.155, width, fontSize: 0.018, maxHeight: 0.165 };
  const infoBottom = corner.y + corner.maxHeight;
  const subTop = subtitle.bottom - subtitleMaxH;
  return {
    aspect,
    ratio,
    safe,
    platformUi: [
      { id: "top", label: "hlavička aplikace (účet, vyhledávání)", box: { x0: 0, y0: 0, x1: 1, y1: safe.y0 } },
      { id: "right", label: "sloupec tlačítek (líbí se, komentáře, sdílení)", box: { x0: safe.x1, y0: 0.3, x1: 1, y1: 0.9 } },
      { id: "bottom", label: "popisek videa, hudba, ovládání", box: { x0: 0, y0: safe.y1, x1: 1, y1: 1 } },
    ],
    reserved: [
      { id: "caption", box: { x0: caption.x, y0: caption.y, x1: caption.x + caption.maxWidth, y1: caption.y + caption.fontSize * 1.9 } },
      { id: "boards", box: { x0: corner.x, y0: corner.y, x1: corner.x + corner.width, y1: infoBottom } },
      { id: "subtitles", box: { x0: centerX - width / 2, y0: subTop, x1: centerX + width / 2, y1: subtitle.bottom } },
    ],
    stage: { centerX, faceX0: safe.x0, faceX1: safe.x1, groundY: 0.86, bustTop: 0.26, heights, spread: "even", otsFrontX: 0.2, otsBackX: [0.62, 0.74] },
    subtitle,
    caption,
    corner,
    title: {
      centerX,
      maxWidth: width,
      titleY: 0.19,
      titleSize: 0.045,
      titleStep: 0.05,
      badgeY: 0.275,
      badgeH: 0.035,
      badgeW: 0.12 / ratio,
      badgeSize: 0.02,
      episodeY: 0.4,
      episodeSize: 0.032,
      episodeStep: 0.038,
      loglineY: 0.51,
      loglineSize: 0.02,
      loglineStep: 0.026,
      loglineLines: 4,
      bottom: subTop - MARGIN,
    },
    vote: {
      centerX,
      maxWidth: width,
      headY: 0.15,
      headSize: 0.032,
      headStep: 0.038,
      questionY: 0.24,
      questionSize: 0.022,
      questionStep: 0.028,
      questionLines: 3,
      questionChars: Math.floor((width * ratio) / (0.022 * 0.56)),
      cardsTop: 0.35,
      cardsBottom: subTop - MARGIN,
      cardW: width,
      cardMaxH: 0.07,
      gap: 0.015,
      fontSize: 0.02,
      labelLines: 2,
      labelChars: 30,
    },
  };
}

// ── geometrie ────────────────────────────────────────────────────────────────

export const intersects = (a: Box, b: Box, eps = 0.0005) => a.x0 < b.x1 - eps && b.x0 < a.x1 - eps && a.y0 < b.y1 - eps && b.y0 < a.y1 - eps;
export const insideBox = (inner: Box, outer: Box, eps = 0.0005) => inner.x0 >= outer.x0 - eps && inner.x1 <= outer.x1 + eps && inner.y0 >= outer.y0 - eps && inner.y1 <= outer.y1 + eps;
const clamp = (v: number, lo: number, hi: number) => (lo > hi ? (lo + hi) / 2 : Math.min(hi, Math.max(lo, v)));

/** Šířka textu jako podíl šířky snímku (odhad pro DejaVu Sans, ~0,56 em na znak, tučné ~0,62). */
export const textWidth = (layout: Pick<FrameLayout, "ratio">, chars: number, fontSize: number, bold = false) => (chars * fontSize * (bold ? 0.62 : 0.56)) / layout.ratio;
/** Kolik znaků se vejde do šířky (podíl šířky snímku). */
export const charsFor = (layout: Pick<FrameLayout, "ratio">, width: number, fontSize: number, bold = false) => Math.max(4, Math.floor((width * layout.ratio) / (fontSize * (bold ? 0.62 : 0.56))));

// ── postavy ──────────────────────────────────────────────────────────────────

/** Středy postav pro daný počet (podíl šířky). */
export function stageSlots(layout: FrameLayout, count: number): number[] {
  if (count <= 0) return [];
  const st = layout.stage;
  if (st.spread === "legacy") {
    return count === 1 ? [0.5] : count === 2 ? [0.3, 0.7] : count === 3 ? [0.2, 0.5, 0.8] : Array.from({ length: count }, (_, i) => 0.12 + (0.76 * i) / (count - 1));
  }
  if (count === 1) return [st.centerX];
  return Array.from({ length: count }, (_, i) => st.faceX0 + ((st.faceX1 - st.faceX0) * (i + 0.5)) / count);
}

/** Kolik místa (podíl šířky) má jedna postava, když jich je na scéně `count`. */
export function slotWidth(layout: FrameLayout, count: number): number {
  const xs = stageSlots(layout, count);
  if (xs.length < 2) return layout.stage.faceX1 - layout.stage.faceX0;
  return Math.min(...xs.slice(1).map((x, i) => x - xs[i]!));
}

export interface Figure {
  /** střed postavy (podíl šířky) */
  x: number;
  /** výška obrázku postavy (podíl výšky) */
  height: number;
  /** horní okraj obrázku postavy (podíl výšky) */
  top: number;
  anchor: "ground" | "bust";
}

/** Šířka obrázku postavy jako podíl šířky snímku. */
export const spriteWidth = (layout: Pick<FrameLayout, "ratio">, height: number) => (height * SPRITE_ASPECT) / layout.ratio;

/** Kde je v obraze obličej postavy. */
export function faceBox(layout: Pick<FrameLayout, "ratio">, f: Pick<Figure, "x" | "height" | "top">): Box {
  const w = spriteWidth(layout, f.height);
  const left = f.x - w / 2;
  return { x0: left + FACE_BOX.x0 * w, x1: left + FACE_BOX.x1 * w, y0: f.top + FACE_BOX.y0 * f.height, y1: f.top + FACE_BOX.y1 * f.height };
}

/** Svislé meze pro obličej ve sloupci x0–x1: bezpečná zóna a vyhrazená místa nad/pod ním. */
function faceLimits(layout: FrameLayout, x0: number, x1: number): { top: number; bottom: number } {
  let top = layout.safe.y0;
  let bottom = layout.safe.y1;
  for (const r of layout.reserved) {
    if (r.box.x1 <= x0 || r.box.x0 >= x1) continue;
    const mid = (r.box.y0 + r.box.y1) / 2;
    if (mid < 0.5) top = Math.max(top, r.box.y1 + MARGIN);
    else bottom = Math.min(bottom, r.box.y0 - MARGIN);
  }
  return { top, bottom };
}

/**
 * Umístí postavu tak, aby obličej byl v bezpečné zóně, nezasahoval do titulků, tabulí a popisku
 * a vešel se vedle ostatních (`slot` = místo na jednu postavu). Postava se podle potřeby
 * zmenší/zvětší a posune; na zemi stojí, dokud to jde.
 */
export function fitFigure(layout: FrameLayout, wanted: { x: number; height: number; anchor: Figure["anchor"] }, slot: number): Figure {
  const st = layout.stage;
  const faceSpan = FACE_BOX.x1 - FACE_BOX.x0;
  const faceW = (h: number) => spriteWidth(layout, h) * faceSpan;
  const maxByWidth = (Math.min(slot * 0.96, st.faceX1 - st.faceX0) * layout.ratio) / (SPRITE_ASPECT * faceSpan);
  let height = Math.min(wanted.height, maxByWidth);
  let x = wanted.x;
  let top = 0;

  for (let pass = 0; pass < 2; pass++) {
    x = clamp(wanted.x, st.faceX0 + faceW(height) / 2, st.faceX1 - faceW(height) / 2);
    const lim = faceLimits(layout, x - faceW(height) / 2, x + faceW(height) / 2);
    height = Math.min(height, (lim.bottom - lim.top) / (FACE_BOX.y1 - FACE_BOX.y0));
    if (wanted.anchor === "bust") {
      height = Math.min(height, (lim.bottom - Math.max(st.bustTop, lim.top - FACE_BOX.y0 * height)) / FACE_BOX.y1);
      top = Math.max(st.bustTop, lim.top - FACE_BOX.y0 * height);
    } else {
      const maxH = (st.groundY - lim.top) / (1 - FACE_BOX.y0);
      const minH = (st.groundY - lim.bottom) / (1 - FACE_BOX.y1);
      if (height > maxH) height = maxH;
      if (height < minH) height = Math.min(minH, maxByWidth);
      top = st.groundY - height;
      // Malá postava, které by obličej zajel do titulků: radši ji zvedneme, než aby ji titulky zakryly.
      if (top + FACE_BOX.y1 * height > lim.bottom) top = lim.bottom - FACE_BOX.y1 * height;
      if (top + FACE_BOX.y0 * height < lim.top) top = lim.top - FACE_BOX.y0 * height;
    }
    wanted = { ...wanted, height };
  }
  x = clamp(wanted.x, st.faceX0 + faceW(height) / 2, st.faceX1 - faceW(height) / 2);
  const r3 = (v: number) => Math.round(v * 1000) / 1000;
  return { x: r3(x), height: r3(height), top: r3(top), anchor: wanted.anchor };
}

// ── rozhraní: titulky, popisek, tabule ──────────────────────────────────────

/** Box titulku (podíly snímku) – stejný výpočet jako při kreslení. */
export function subtitleBox(layout: FrameLayout, lines: string[], speaker: string | null): Box {
  const s = layout.subtitle;
  const rows = lines.length + (speaker ? 1 : 0);
  const maxW = Math.max(...lines.map((l) => textWidth(layout, l.length, s.fontSize)), speaker ? textWidth(layout, speaker.length, s.fontSize * 0.8, true) : 0);
  const w = Math.min(s.maxWidth, maxW + (s.fontSize * 1.6) / layout.ratio);
  const h = rows * s.lineHeight + s.fontSize * 0.7;
  return { x0: s.centerX - w / 2, x1: s.centerX + w / 2, y0: s.bottom - h, y1: s.bottom };
}

/** Popisek lokace (zkrácený, aby se vešel). */
export function captionBox(layout: FrameLayout, text: string): { box: Box; text: string } {
  const c = layout.caption;
  // Popisek je tučný (samolepka) → měří se tučným písmem.
  const max = charsFor(layout, c.maxWidth - (c.fontSize * 1.6) / layout.ratio, c.fontSize, true);
  const t = trimTo(text, max);
  const w = Math.min(c.maxWidth, textWidth(layout, t.length, c.fontSize, true) + (c.fontSize * 1.6) / layout.ratio);
  return { box: { x0: c.x, y0: c.y, x1: c.x + w, y1: c.y + c.fontSize * 1.9 }, text: t };
}

export interface BoardRowLike {
  label: string;
  value?: string;
  tone?: "ok" | "warn" | "muted" | "accent";
}

export interface MeasuredCornerBoard {
  box: Box;
  title: string;
  rows: { lines: string[]; value?: string; tone?: BoardRowLike["tone"]; y: number }[];
  /** Kolik řádků tabule se nevešlo. */
  dropped: number;
}

/** Informační tabule (rozhodnutí, kasa, milník): rozměry a zalomené řádky; co se nevejde, vynechá. */
export function measureCornerBoard(layout: FrameLayout, board: { title: string; rows: BoardRowLike[] }): MeasuredCornerBoard {
  const c = layout.corner;
  const fs = c.fontSize;
  const lh = fs * 1.45;
  const maxChars = charsFor(layout, c.width - (fs * 2) / layout.ratio, fs);
  const rows: MeasuredCornerBoard["rows"] = [];
  let ry = c.y + fs * 3.15;
  let height = fs * 3.65;
  let dropped = 0;
  for (const row of board.rows) {
    const wrapped = wrapText(row.label, row.value ? maxChars - row.value.length - 2 : maxChars).slice(0, 3);
    const add = lh * wrapped.length + fs * 0.25;
    if (rows.length && height + add > c.maxHeight + 1e-9) {
      dropped++;
      continue;
    }
    rows.push({ lines: wrapped, value: row.value, tone: row.tone, y: ry });
    ry += add;
    height += add;
  }
  return { box: { x0: c.x, y0: c.y, x1: c.x + c.width, y1: c.y + height }, title: trimTo(board.title.toUpperCase(), maxChars), rows, dropped };
}

export interface TextOp {
  x: number;
  y: number;
  size: number;
  text: string;
  anchor: "start" | "middle" | "end";
  bold?: boolean;
  italic?: boolean;
  fill: string;
  /** Tlustý tmavý obrys (nadpisy ve stylu krátkých videí). */
  outline?: boolean;
}
export interface RectOp {
  box: Box;
  rx: number;
  fill: string;
  opacity?: number;
  stroke?: string;
}
export interface CircleOp {
  cx: number;
  cy: number;
  r: number;
  fill: string;
}
export interface DrawOps {
  rects: RectOp[];
  circles: CircleOp[];
  texts: TextOp[];
}

/** Obal textu (podíly snímku) – pro kontrolu překryvů. */
export function textBox(layout: FrameLayout, t: TextOp): Box {
  const w = textWidth(layout, t.text.length, t.size, t.bold);
  const x0 = t.anchor === "middle" ? t.x - w / 2 : t.anchor === "end" ? t.x - w : t.x;
  return { x0, x1: x0 + w, y0: t.y - t.size * 0.8, y1: t.y + t.size * 0.25 };
}

/** Celoobrazovková tabule: úvodní titulek dílu, nebo výzva k hlasování s kartami voleb. */
export function fullBoardOps(
  layout: FrameLayout,
  board: { kind: string; title: string; subtitle?: string; rows: BoardRowLike[] },
  colors: { tone: (t: BoardRowLike["tone"] | undefined) => string },
): DrawOps {
  const ops: DrawOps = { rects: [], circles: [], texts: [] };
  const text = (x: number, y: number, size: number, value: string, extra: Partial<TextOp> = {}) =>
    ops.texts.push({ x, y, size, text: value, anchor: "middle", fill: "#fff", ...extra });

  if (board.kind === "title") {
    const t = layout.title;
    const [episodeTitle, logline] = board.rows;
    const titleLines = wrapText(board.title, charsFor(layout, t.maxWidth, t.titleSize, true)).slice(0, 2);
    const shift = (titleLines.length - 1) * t.titleStep;
    titleLines.forEach((l, i) => text(t.centerX, t.titleY + i * t.titleStep, t.titleSize, l, { bold: true, outline: true }));
    const by = t.badgeY + shift;
    ops.rects.push({ box: { x0: t.centerX - t.badgeW / 2, x1: t.centerX + t.badgeW / 2, y0: by, y1: by + t.badgeH }, rx: t.badgeH / 2, fill: "#e63946" });
    text(t.centerX, by + t.badgeH * 0.69, t.badgeSize, board.subtitle ?? "", { bold: true });
    const ep = wrapText(episodeTitle?.label ?? "", charsFor(layout, t.maxWidth, t.episodeSize, true)).slice(0, 2);
    const epShift = shift + (ep.length - 1) * t.episodeStep;
    ep.forEach((l, i) => text(t.centerX, t.episodeY + shift + i * t.episodeStep, t.episodeSize, l, { bold: true, fill: "#ffd166", outline: true }));
    // Logline dostane tolik řádků, kolik se vejde nad titulky.
    const firstY = t.loglineY + epShift;
    const lines = Math.min(t.loglineLines, Math.floor((t.bottom - t.loglineSize * 0.25 - firstY) / t.loglineStep + 1e-9) + 1);
    wrapText(logline?.label ?? "", Math.min(64, charsFor(layout, t.maxWidth, t.loglineSize)))
      .slice(0, Math.max(0, lines))
      .forEach((l, i) => text(t.centerX, t.loglineY + epShift + i * t.loglineStep, t.loglineSize, l, { fill: "#ffffff", bold: true, outline: true }));
    // Tmavá tabule pod celým titulkem: čitelný nadpis i přes rušné pozadí haly.
    const textOps = ops.texts.filter((o) => o.text);
    const wide = Math.max(...textOps.map((o) => textWidth(layout, o.text.length, o.size, o.bold)));
    const pw = Math.min(t.maxWidth, wide + 0.06 / layout.ratio + 0.04);
    const top = t.titleY - t.titleSize * 1.05;
    const last = textOps.filter((o) => o.size !== t.badgeSize);
    const bottom = Math.max(...last.map((o) => o.y)) + t.titleSize * 0.22;
    ops.rects.unshift({ box: { x0: t.centerX - pw / 2, x1: t.centerX + pw / 2, y0: Math.max(0.02, top), y1: bottom }, rx: 0.035, fill: "#0f1626", opacity: 0.8, stroke: "#f4c430" });
    return ops;
  }

  // Hlasování: nadpis, otázka a karty voleb.
  const v = layout.vote;
  const head = wrapText(board.title, charsFor(layout, v.maxWidth, v.headSize, true)).slice(0, 2);
  head.forEach((l, i) => text(v.centerX, v.headY + i * v.headStep, v.headSize, l, { bold: true, fill: "#ffd166", outline: true }));
  const shift = (head.length - 1) * v.headStep;
  const q = wrapText(board.subtitle ?? "", Math.min(v.questionChars, charsFor(layout, v.maxWidth, v.questionSize, true))).slice(0, v.questionLines);
  q.forEach((l, i) => text(v.centerX, v.questionY + shift + i * v.questionStep, v.questionSize, l, { bold: true, outline: true }));
  const n = Math.max(1, board.rows.length);
  const cardH = Math.min(v.cardMaxH, (v.cardsBottom - v.cardsTop - v.gap * (n - 1)) / n);
  const cardX = v.centerX - v.cardW / 2;
  const fs = Math.min(v.fontSize, cardH / (v.labelLines + 1.2));
  board.rows.forEach((row, i) => {
    const y = v.cardsTop + i * (cardH + v.gap);
    const tone = colors.tone(row.tone ?? "accent");
    // Světlá karta s tlustým tmavým obrysem (styl samolepky).
    ops.rects.push({ box: { x0: cardX, x1: cardX + v.cardW, y0: y, y1: y + cardH }, rx: cardH * 0.25, fill: "#fffdf5", stroke: "#14111f" });
    // Kolečko s písmenem jen u voleb („A  …“); řádek bez písmene (výzva k akci) je přes celou kartu.
    const [letter, ...rest] = row.label.split("  ");
    const badge = rest.length > 0;
    const cx = cardX + (cardH * 0.6) / layout.ratio;
    if (badge) {
      ops.circles.push({ cx, cy: y + cardH / 2, r: cardH * 0.32, fill: "#e63946" });
      const ls = (letter ?? "").length > 1 ? fs * 0.82 : fs * 1.2;
      text(cx, y + cardH / 2 + ls * 0.36, ls, letter ?? "", { bold: true });
    }
    const valueW = row.value ? textWidth(layout, row.value.length, fs, true) : 0;
    const labelX = badge ? cardX + (cardH * 1.15) / layout.ratio : cardX + (fs * 1.2) / layout.ratio;
    const room = cardX + v.cardW - (fs * 1.5) / layout.ratio - valueW - labelX;
    const maxChars = Math.min(v.labelChars, charsFor(layout, room, fs, true));
    const label = badge ? rest.join("  ") : row.label;
    const lines = v.labelLines > 1 ? wrapText(label, maxChars).slice(0, v.labelLines) : [trimTo(label, maxChars)];
    if (v.labelLines > 1 && wrapText(label, maxChars).length > v.labelLines) lines[lines.length - 1] = trimTo(`${lines.at(-1)!} …`, maxChars);
    const lh = fs * 1.2;
    const firstY = y + cardH / 2 + fs * 0.36 - ((lines.length - 1) * lh) / 2;
    lines.forEach((l, k) => text(labelX, firstY + k * lh, fs, l, { anchor: "start", fill: badge ? "#14111f" : "#6b6255", bold: badge }));
    if (row.value) text(cardX + v.cardW - fs / layout.ratio, y + cardH / 2 + fs * 0.36, fs, row.value, { anchor: "end", bold: true, fill: tone });
  });
  return ops;
}

/** Obaly všech prvků celoobrazovkové tabule (pro testy a kontrolu bezpečné zóny). */
export function drawOpsBoxes(layout: FrameLayout, ops: DrawOps): Box[] {
  return [
    ...ops.rects.map((r) => r.box),
    ...ops.circles.map((c) => ({ x0: c.cx - c.r / layout.ratio, x1: c.cx + c.r / layout.ratio, y0: c.cy - c.r, y1: c.cy + c.r })),
    ...ops.texts.filter((t) => t.text).map((t) => textBox(layout, t)),
  ];
}

// ── text ─────────────────────────────────────────────────────────────────────

/** Zalomí text na řádky do `max` znaků (po slovech; příliš dlouhé slovo rozdělí). */
export function wrapText(text: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    while (word.length > max) {
      if (line) lines.push(line), (line = "");
      lines.push(word.slice(0, max - 1) + "-");
      word = word.slice(max - 1);
    }
    if (!line) line = word;
    else if (line.length + 1 + word.length <= max) line += ` ${word}`;
    else lines.push(line), (line = word);
  }
  if (line) lines.push(line);
  return lines;
}

export const trimTo = (s: string, max: number) => (s.length > max ? `${s.slice(0, Math.max(1, max - 1))}…` : s);
