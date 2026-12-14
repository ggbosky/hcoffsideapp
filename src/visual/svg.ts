import type { Character, Expression, Location } from "../domain";
import { captionBox, fullBoardOps, measureCornerBoard, subtitleBox, trimTo, wrapText, type DrawOps, type FrameLayout } from "./layout";
import type { Board, BoardRow, Caption, CharacterOnStage, SegmentPlan, SubtitleCue } from "./plan";

/*
 * Grafika jako SVG (převod na PNG řeší raster.ts). Používá se pro:
 *  - zástupné obrázky (pozadí lokace, postava v daném výrazu), když chybí v knihovně,
 *  - vrstvu scény (pozadí + postavy) pro každý vizuální stav,
 *  - vrstvu rozhraní (titulky, tabule, popisek lokace) s průhledným pozadím.
 */

export const FONT = "DejaVu Sans";
/** Rozměry zástupného obrázku postavy (2:3, celá postava). */
export const SPRITE_W = 600;
export const SPRITE_H = 900;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const n = (v: number) => Math.round(v * 100) / 100;

export function svgDoc(viewW: number, viewH: number, body: string, outW = viewW, outH = viewH): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${outW}" height="${outH}" viewBox="0 0 ${viewW} ${viewH}" font-family="${FONT}">${body}</svg>`;
}

const EXPRESSION_LABEL: Record<Expression, string> = {
  neutral: "neutrální",
  talking: "mluví",
  surprised: "překvapený",
  tired: "unavený",
  happy: "radost",
  angry: "naštvaný",
  worried: "ustaraný",
  sad: "smutný",
};

/** Jednoduchý deterministický hash → čísla pro „náhodné“ detaily zástupných obrázků. */
function seeded(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

// ── zástupná postava ─────────────────────────────────────────────────────────

/** Zástupný obrázek postavy: figurka v barvách postavy, obličej podle výrazu, jmenovka. Průhledné pozadí. */
export function placeholderCharacterSvg(character: Pick<Character, "id" | "name" | "nickname" | "canSpeak" | "visual"> | null, id: string, expression: Expression): string {
  const [main = "#4a6fa5", second = "#22304a"] = character?.visual.palette ?? [];
  const skin = character && !character.canSpeak ? main : "#f1c9a0";
  const name = character ? (character.nickname ?? character.name) : id;
  const face = faceSvg(expression);
  const body = `
    <ellipse cx="300" cy="868" rx="170" ry="18" fill="#000" opacity="0.18"/>
    <rect x="205" y="640" width="78" height="220" rx="30" fill="${second}"/>
    <rect x="317" y="640" width="78" height="220" rx="30" fill="${second}"/>
    <rect x="95" y="400" width="80" height="270" rx="40" fill="${main}" transform="rotate(${expression === "surprised" ? 25 : 8} 135 410)"/>
    <rect x="425" y="400" width="80" height="270" rx="40" fill="${main}" transform="rotate(${expression === "surprised" ? -25 : -8} 465 410)"/>
    <rect x="150" y="370" width="300" height="320" rx="70" fill="${main}"/>
    <rect x="150" y="520" width="300" height="26" fill="${second}" opacity="0.35"/>
    <circle cx="300" cy="230" r="125" fill="${skin}" stroke="#00000022" stroke-width="4"/>
    <path d="M178 200 Q300 60 422 200 Q400 120 300 105 Q200 120 178 200Z" fill="${second}" opacity="0.85"/>
    ${face}
    <rect x="120" y="752" width="360" height="104" rx="30" fill="#0e1626" opacity="0.88"/>
    <text x="300" y="798" font-size="40" font-weight="bold" fill="#fff" text-anchor="middle">${esc(trimTo(name, 16))}</text>
    <text x="300" y="836" font-size="22" fill="#c9d4ea" text-anchor="middle">zástupný obrázek · ${EXPRESSION_LABEL[expression]}</text>`;
  return svgDoc(SPRITE_W, SPRITE_H, body);
}

function faceSvg(e: Expression): string {
  const stroke = `stroke="#2b1d14" stroke-width="9" stroke-linecap="round" fill="none"`;
  const eyes = {
    open: `<circle cx="255" cy="225" r="13" fill="#2b1d14"/><circle cx="345" cy="225" r="13" fill="#2b1d14"/>`,
    wide: `<circle cx="255" cy="222" r="20" fill="#fff" stroke="#2b1d14" stroke-width="5"/><circle cx="255" cy="222" r="9" fill="#2b1d14"/><circle cx="345" cy="222" r="20" fill="#fff" stroke="#2b1d14" stroke-width="5"/><circle cx="345" cy="222" r="9" fill="#2b1d14"/>`,
    half: `<path d="M238 228 Q255 238 272 228" ${stroke}/><path d="M328 228 Q345 238 362 228" ${stroke}/><path d="M240 246 Q255 252 270 246" stroke="#8a5a44" stroke-width="5" fill="none" opacity="0.6"/><path d="M330 246 Q345 252 360 246" stroke="#8a5a44" stroke-width="5" fill="none" opacity="0.6"/>`,
    happy: `<path d="M238 230 Q255 212 272 230" ${stroke}/><path d="M328 230 Q345 212 362 230" ${stroke}/>`,
  };
  const brows: Partial<Record<Expression, string>> = {
    surprised: `<path d="M232 180 Q255 160 278 180" ${stroke}/><path d="M322 180 Q345 160 368 180" ${stroke}/>`,
    angry: `<path d="M232 188 L278 204" ${stroke}/><path d="M368 188 L322 204" ${stroke}/>`,
    worried: `<path d="M232 200 L278 186" ${stroke}/><path d="M368 200 L322 186" ${stroke}/>`,
    sad: `<path d="M234 202 L276 190" ${stroke}/><path d="M366 202 L324 190" ${stroke}/>`,
    tired: `<path d="M236 200 L276 202" ${stroke}/><path d="M324 202 L364 200" ${stroke}/>`,
  };
  const mouth: Record<Expression, string> = {
    neutral: `<path d="M262 300 L338 300" ${stroke}/>`,
    talking: `<ellipse cx="300" cy="302" rx="36" ry="26" fill="#5a1f1f" stroke="#2b1d14" stroke-width="6"/><ellipse cx="300" cy="314" rx="20" ry="9" fill="#e07a7a"/>`,
    surprised: `<ellipse cx="300" cy="306" rx="22" ry="30" fill="#5a1f1f" stroke="#2b1d14" stroke-width="6"/>`,
    tired: `<path d="M265 304 Q282 296 300 304 Q318 312 335 304" ${stroke}/>`,
    happy: `<path d="M255 290 Q300 340 345 290" ${stroke}/>`,
    angry: `<path d="M262 310 Q300 290 338 310" ${stroke}/>`,
    worried: `<path d="M265 306 Q283 296 300 306 Q317 316 335 306" ${stroke}/>`,
    sad: `<path d="M260 316 Q300 282 340 316" ${stroke}/>`,
  };
  const eyeKind = e === "surprised" ? "wide" : e === "tired" ? "half" : e === "happy" ? "happy" : "open";
  return `${eyes[eyeKind]}${brows[e] ?? `<path d="M236 192 L276 190" ${stroke}/><path d="M324 190 L364 192" ${stroke}/>`}${mouth[e]}`;
}

// ── zástupné pozadí ──────────────────────────────────────────────────────────

/** Zástupné pozadí lokace: barvy lokace, jednoduchá „architektura“ a popis, co tu má být. */
export function placeholderBackgroundSvg(location: Pick<Location, "id" | "name" | "visualNotes" | "visual"> | null, id: string, w = 1920, h = 1080): string {
  const [c0 = "#1d3557", c1 = "#457b9d", c2 = "#f1faee"] = location?.visual.palette ?? [];
  const rnd = seeded(id);
  const floorY = h * 0.72;
  let shapes = "";
  const count = 5 + Math.floor(rnd() * 4);
  for (let i = 0; i < count; i++) {
    const bw = w * (0.06 + rnd() * 0.1);
    const bh = h * (0.12 + rnd() * 0.28);
    const x = (w / count) * i + rnd() * (w / count - bw);
    const y = h * 0.12 + rnd() * (floorY - h * 0.12 - bh - 20);
    shapes += `<rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" rx="10" fill="${c2}" opacity="${n(0.06 + rnd() * 0.1)}"/>`;
  }
  const notes = wrapText(location?.visualNotes ?? "", 70).slice(0, 2);
  const body = `
    <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c0}"/><stop offset="1" stop-color="${c1}"/></linearGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#bg)"/>
    ${shapes}
    <rect y="${n(floorY)}" width="${w}" height="${n(h - floorY)}" fill="${c2}" opacity="0.18"/>
    <rect y="${n(floorY)}" width="${w}" height="6" fill="${c2}" opacity="0.35"/>
    <g opacity="0.55">
      <text x="${w / 2}" y="${n(h * 0.2)}" font-size="${n(h * 0.06)}" font-weight="bold" fill="${c2}" text-anchor="middle">${esc(location?.name ?? id)}</text>
      <text x="${w / 2}" y="${n(h * 0.255)}" font-size="${n(h * 0.026)}" fill="${c2}" text-anchor="middle">ZÁSTUPNÉ POZADÍ – obrázek lokace zatím chybí v knihovně</text>
      ${notes.map((l, i) => `<text x="${w / 2}" y="${n(h * (0.3 + i * 0.035))}" font-size="${n(h * 0.024)}" fill="${c2}" text-anchor="middle" font-style="italic">${esc(l)}</text>`).join("")}
    </g>`;
  return svgDoc(w, h, body);
}

/** Pozadí úvodu a výzvy k hlasování (bez obrázku): tmavý gradient s motivem kluziště. */
export function titleBackground(w: number, h: number): string {
  const rnd = seeded("title");
  let pucks = "";
  for (let i = 0; i < 14; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = h * (0.01 + rnd() * 0.025);
    pucks += `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(r * 1.6)}" ry="${n(r)}" fill="#ffffff" opacity="${n(0.04 + rnd() * 0.05)}"/>`;
  }
  return `
    <defs><linearGradient id="tbg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0b1730"/><stop offset="0.6" stop-color="#16325c"/><stop offset="1" stop-color="#5c1a2b"/></linearGradient></defs>
    <rect width="${w}" height="${h}" fill="url(#tbg)"/>
    <circle cx="${w / 2}" cy="${h / 2}" r="${n(h * 0.34)}" fill="none" stroke="#e63946" stroke-width="${n(h * 0.008)}" opacity="0.35"/>
    <rect x="${n(w / 2 - h * 0.004)}" width="${n(h * 0.008)}" height="${h}" fill="#e63946" opacity="0.25"/>
    <rect x="${n(w * 0.22)}" width="${n(h * 0.008)}" height="${h}" fill="#457b9d" opacity="0.3"/>
    <rect x="${n(w * 0.78)}" width="${n(h * 0.008)}" height="${h}" fill="#457b9d" opacity="0.3"/>
    ${pucks}`;
}

// ── vrstva scény ─────────────────────────────────────────────────────────────

export interface ImageRef {
  /** data: URI obrázku */
  href: string;
  width: number;
  height: number;
}

export interface WorldLayerInput {
  w: number;
  h: number;
  segment: Pick<SegmentPlan, "background">;
  background: ImageRef | null;
  characters: { stage: CharacterOnStage; image: ImageRef }[];
}

/** Vrstva scény (pozadí + postavy) pro jeden vizuální stav. Kreslí se ve vyšším rozlišení (`scale`) kvůli pohybu kamery. */
export function worldLayerSvg(opts: WorldLayerInput & { scale: number }): string {
  return svgDoc(opts.w, opts.h, worldLayerBody(opts), Math.round(opts.w * opts.scale), Math.round(opts.h * opts.scale));
}

export function worldLayerBody(opts: WorldLayerInput): string {
  const { w, h, segment } = opts;
  const bg = segment.background;
  let body = bg.kind === "title" || !opts.background ? titleBackground(w, h) : `<image x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" xlink:href="${opts.background.href}" href="${opts.background.href}"/>`;
  if (bg.tint) body += `<rect width="${w}" height="${h}" fill="${bg.tint.color}" opacity="${bg.tint.opacity}"/>`;

  // Mluvčí se kreslí jako poslední (je v popředí).
  const ordered = [...opts.characters].sort((a, b) => Number(a.stage.speaking) - Number(b.stage.speaking));
  for (const { stage, image } of ordered) {
    const ch = h * stage.height;
    const cw = ch * (image.width / image.height);
    const x = w * stage.x - cw / 2;
    // Starší plány (bez `top`) počítaly s rozložením 16:9.
    const y = h * (stage.top ?? (stage.anchor === "bust" ? 0.08 : 0.97 - stage.height));
    if (stage.anchor === "ground") {
      body += `<ellipse cx="${n(w * stage.x)}" cy="${n(y + ch - h * 0.005)}" rx="${n(cw * 0.32)}" ry="${n(h * 0.018)}" fill="#000" opacity="${n(0.28 * stage.opacity)}"/>`;
    }
    if (stage.speaking) {
      body += `<ellipse cx="${n(w * stage.x)}" cy="${n(y + ch * 0.45)}" rx="${n(cw * 0.55)}" ry="${n(ch * 0.55)}" fill="#ffe8a3" opacity="0.10"/>`;
    }
    body += `<image x="${n(x)}" y="${n(y)}" width="${n(cw)}" height="${n(ch)}" opacity="${stage.opacity}" preserveAspectRatio="xMidYMid meet" xlink:href="${image.href}" href="${image.href}"/>`;
  }
  // Jemná vinětace
  body += `<defs><radialGradient id="vig" cx="0.5" cy="0.5" r="0.75"><stop offset="0.65" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.35"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#vig)"/>`;
  return body;
}

// ── vrstva rozhraní: titulky, tabule, popisek ───────────────────────────────

const TONE: Record<NonNullable<BoardRow["tone"]>, string> = { ok: "#6ee7a0", warn: "#ffb84d", muted: "#b8c4da", accent: "#ffd166" };

export interface UiContent {
  subtitle: SubtitleCue | null;
  boards: Board[];
  caption: Caption | null;
}

export interface UiOptions {
  layout: FrameLayout;
  burnInSubtitles: boolean;
  showSpeaker: boolean;
}

export function uiLayerBody(w: number, h: number, ui: UiContent, opts: UiOptions): string {
  let body = "";
  if (ui.caption) body += captionSvg(w, h, ui.caption.text, opts.layout);
  for (const b of ui.boards) body += b.layout === "full" ? opsSvg(w, h, fullBoardOps(opts.layout, b, { tone: (t) => TONE[t ?? "accent"] })) : cornerBoardSvg(w, h, b, opts.layout);
  if (ui.subtitle && opts.burnInSubtitles) body += subtitleSvg(w, h, ui.subtitle, opts);
  return body;
}

export const isUiEmpty = (ui: UiContent, burnIn: boolean) => !ui.caption && ui.boards.length === 0 && !(ui.subtitle && burnIn);

function subtitleSvg(w: number, h: number, cue: SubtitleCue, opts: UiOptions): string {
  const s = opts.layout.subtitle;
  const fs = h * s.fontSize;
  const lh = h * s.lineHeight;
  const speaker = opts.showSpeaker && cue.speaker ? cue.speaker : null;
  const box = subtitleBox(opts.layout, cue.lines, speaker);
  const cx = w * s.centerX;
  const y = h * box.y0;
  let t = "";
  let ty = y + fs * 0.35 + lh * 0.8;
  if (speaker) {
    t += `<text x="${n(cx)}" y="${n(ty)}" font-size="${n(fs * 0.8)}" font-weight="bold" fill="#ffd166" text-anchor="middle">${esc(speaker)}</text>`;
    ty += lh;
  }
  for (const line of cue.lines) {
    t += `<text x="${n(cx)}" y="${n(ty)}" font-size="${n(fs)}" fill="#ffffff" text-anchor="middle">${esc(line)}</text>`;
    ty += lh;
  }
  return `<rect x="${n(w * box.x0)}" y="${n(y)}" width="${n(w * (box.x1 - box.x0))}" height="${n(h * (box.y1 - box.y0))}" rx="${n(fs * 0.4)}" fill="#05080f" opacity="0.72"/>${t}`;
}

function captionSvg(w: number, h: number, text: string, layout: FrameLayout): string {
  const fs = h * layout.caption.fontSize;
  const { box, text: t } = captionBox(layout, text);
  const x = w * box.x0;
  const y = h * box.y0;
  return `<g><rect x="${n(x)}" y="${n(y)}" width="${n(w * (box.x1 - box.x0))}" height="${n(h * (box.y1 - box.y0))}" rx="${n(fs * 0.95)}" fill="#05080f" opacity="0.65"/>
    <rect x="${n(x)}" y="${n(y)}" width="${n(fs * 0.4)}" height="${n(fs * 1.9)}" rx="${n(fs * 0.2)}" fill="#e63946"/>
    <text x="${n(x + fs * 0.9)}" y="${n(y + fs * 1.3)}" font-size="${n(fs)}" fill="#fff">${esc(t)}</text></g>`;
}

function cornerBoardSvg(w: number, h: number, b: Board, layout: FrameLayout): string {
  const m = measureCornerBoard(layout, b);
  const fs = h * layout.corner.fontSize;
  const lh = fs * 1.45;
  const x = w * m.box.x0;
  const y = h * m.box.y0;
  const bw = w * (m.box.x1 - m.box.x0);
  let rows = "";
  for (const row of m.rows) {
    const ry = h * row.y;
    row.lines.forEach((l, i) => {
      rows += `<text x="${n(x + fs * 0.9)}" y="${n(ry + i * lh)}" font-size="${n(fs)}" fill="${row.tone === "muted" ? TONE.muted : "#fff"}">${esc(l)}</text>`;
    });
    if (row.value) rows += `<text x="${n(x + bw - fs * 0.9)}" y="${n(ry)}" font-size="${n(fs)}" font-weight="bold" fill="${TONE[row.tone ?? "muted"]}" text-anchor="end">${esc(row.value)}</text>`;
  }
  return `<g><rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(h * (m.box.y1 - m.box.y0))}" rx="${n(fs * 0.6)}" fill="#0a1222" opacity="0.86" stroke="#ffd166" stroke-opacity="0.5" stroke-width="2"/>
    <text x="${n(x + fs * 0.9)}" y="${n(y + fs * 1.6)}" font-size="${n(fs * 1.05)}" font-weight="bold" fill="#ffd166">${esc(m.title)}</text>${rows}</g>`;
}

/** Vykreslí prvky celoobrazovkové tabule spočítané v layout.ts. */
function opsSvg(w: number, h: number, ops: DrawOps): string {
  let out = "";
  for (const r of ops.rects) {
    out += `<rect x="${n(w * r.box.x0)}" y="${n(h * r.box.y0)}" width="${n(w * (r.box.x1 - r.box.x0))}" height="${n(h * (r.box.y1 - r.box.y0))}" rx="${n(h * r.rx)}" fill="${r.fill}"${r.opacity !== undefined ? ` opacity="${r.opacity}"` : ""}${r.stroke ? ` stroke="${r.stroke}" stroke-width="3"` : ""}/>`;
  }
  for (const c of ops.circles) out += `<circle cx="${n(w * c.cx)}" cy="${n(h * c.cy)}" r="${n(h * c.r)}" fill="${c.fill}"/>`;
  for (const t of ops.texts) {
    if (!t.text) continue;
    out += `<text x="${n(w * t.x)}" y="${n(h * t.y)}" font-size="${n(h * t.size)}"${t.bold ? ` font-weight="bold"` : ""}${t.italic ? ` font-style="italic"` : ""} fill="${t.fill}" text-anchor="${t.anchor}">${esc(t.text)}</text>`;
  }
  return `<g>${out}</g>`;
}

