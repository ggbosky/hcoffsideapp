import type { Character, Expression, Location } from "../domain";
import { backgroundArt, titleBackdrop } from "./art/backgrounds";
import { characterSprite, SPRITE_H as ART_H, SPRITE_W as ART_W } from "./art/characters";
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
export const SPRITE_W = ART_W;
export const SPRITE_H = ART_H;

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const n = (v: number) => Math.round(v * 100) / 100;

export function svgDoc(viewW: number, viewH: number, body: string, outW = viewW, outH = viewH): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${outW}" height="${outH}" viewBox="0 0 ${viewW} ${viewH}" font-family="${FONT}">${body}</svg>`;
}

// ── vestavěná kresba (postavy a pozadí lokací) ───────────────────────────────

/** Vestavěný obrázek postavy (600×900, průhledné pozadí) – viz art/characters.ts. */
export function builtinCharacterSvg(character: Pick<Character, "id" | "canSpeak" | "visual"> | null, id: string, expression: Expression, mouthClosed = false): string {
  return characterSprite(character, id, expression, { mouthClosed });
}

/** Vestavěné pozadí lokace 16:9 – viz art/backgrounds.ts. */
export function builtinBackgroundSvg(location: Pick<Location, "id" | "visual"> | null, id: string, w = 1920, h = 1080): string {
  return backgroundArt(location, id, w, h);
}

/** Pozadí úvodu a výzvy k hlasování (bez obrázku). */
export function titleBackground(w: number, h: number): string {
  return titleBackdrop(w, h);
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
  body += `<defs><radialGradient id="vig" cx="0.5" cy="0.5" r="0.75"><stop offset="0.65" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.16"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#vig)"/>`;
  return body;
}

// ── vrstva rozhraní: titulky, tabule, popisek ───────────────────────────────

/** Barvy hodnot na světlých „samolepkových“ cedulích (tmavší, aby byly čitelné na krémové). */
const TONE: Record<NonNullable<BoardRow["tone"]>, string> = { ok: "#1f8a4c", warn: "#d9480f", muted: "#6b6255", accent: "#c2410c" };
const INK = "#14111f";
const PAPER = "#fffdf5";

export interface UiContent {
  subtitle: SubtitleCue | null;
  /** Karaoke: index právě vyslovovaného slova titulku (počítáno přes všechny řádky). */
  activeWord?: number | null;
  boards: Board[];
  caption: Caption | null;
}

export interface UiOptions {
  layout: FrameLayout;
  /** Barva právě vyslovovaného slova (karaoke). */
  highlightColor?: string;
  burnInSubtitles: boolean;
  showSpeaker: boolean;
}

export function uiLayerBody(w: number, h: number, ui: UiContent, opts: UiOptions): string {
  let body = "";
  if (ui.caption) body += captionSvg(w, h, ui.caption.text, opts.layout);
  for (const b of ui.boards) body += b.layout === "full" ? opsSvg(w, h, fullBoardOps(opts.layout, b, { tone: (t) => TONE[t ?? "accent"] })) : cornerBoardSvg(w, h, b, opts.layout);
  if (ui.subtitle && opts.burnInSubtitles) body += subtitleSvg(w, h, ui.subtitle, opts, ui.activeWord ?? null);
  return body;
}

export const isUiEmpty = (ui: UiContent, burnIn: boolean) => !ui.caption && ui.boards.length === 0 && !(ui.subtitle && burnIn);

/** Stabilní barva jména mluvčího (každá postava má svou, ať divák hned pozná, kdo mluví). */
const SPEAKER_COLORS = ["#ffd166", "#7ee0c3", "#ff9fb0", "#9ad1ff", "#f4a261", "#c9b3ff", "#b5e48c"];
export function speakerColor(name: string): string {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return SPEAKER_COLORS[h % SPEAKER_COLORS.length]!;
}

/**
 * Titulky jako v televizi: tmavý zaoblený pruh s bílým tučným písmem, právě vyslovené slovo žlutě
 * a jméno mluvčího jako barevná štítka na horní hraně pruhu. Postavy za ním nepřekrývají čitelnost.
 */
function subtitleSvg(w: number, h: number, cue: SubtitleCue, opts: UiOptions, active: number | null = null): string {
  const s = opts.layout.subtitle;
  const fs = h * s.fontSize;
  const lh = h * s.lineHeight;
  const speaker = opts.showSpeaker && cue.speaker ? cue.speaker : null;
  const box = subtitleBox(opts.layout, cue.lines, speaker);
  const cx = w * s.centerX;
  const padX = fs * 0.9;
  const padY = fs * 0.45;
  const panelH = cue.lines.length * lh + padY * 2 - (lh - fs) * 0.4;
  const panelBottom = h * box.y1;
  const panelTop = panelBottom - panelH;
  const panelW = Math.min(w * 0.96, w * (box.x1 - box.x0) + padX);
  const px = cx - panelW / 2;
  const sw = Math.max(2, fs * 0.09);
  let t = `<rect x="${n(px + sw)}" y="${n(panelTop + sw * 1.4)}" width="${n(panelW)}" height="${n(panelH)}" rx="${n(fs * 0.55)}" fill="#000" opacity="0.28"/>
    <rect x="${n(px)}" y="${n(panelTop)}" width="${n(panelW)}" height="${n(panelH)}" rx="${n(fs * 0.55)}" fill="#0f1626" fill-opacity="0.86" stroke="#ffffff" stroke-opacity="0.18" stroke-width="${n(sw)}"/>`;
  let ty = panelTop + padY + fs * 0.88;
  let wi = 0;
  for (const line of cue.lines) {
    const ws = line.split(/\s+/).filter(Boolean);
    const spans = ws
      .map((word) => {
        const on = active !== null && wi++ === active;
        return `<tspan${on ? ` fill="${opts.highlightColor ?? "#ffd23f"}"` : ""}>${esc(word)}</tspan>`;
      })
      .join(" ");
    t += `<text x="${n(cx)}" y="${n(ty)}" font-size="${n(fs)}" font-weight="bold" fill="#ffffff" text-anchor="middle">${spans}</text>`;
    ty += lh;
  }
  if (speaker) {
    // Štítka mluvčího sedí na horní hraně pruhu vlevo, takže nic nezakrývá.
    const sfs = fs * 0.6;
    const tw = speaker.length * sfs * 0.72 + sfs * 1.6;
    const th = sfs * 1.6;
    const tx = px + fs * 0.7;
    const ry = panelTop - th * 0.62;
    t += `<rect x="${n(tx)}" y="${n(ry)}" width="${n(tw)}" height="${n(th)}" rx="${n(th * 0.4)}" fill="${speakerColor(speaker)}" stroke="${INK}" stroke-width="${n(Math.max(2, sfs * 0.14))}"/>`;
    t += `<text x="${n(tx + tw / 2)}" y="${n(ry + th * 0.7)}" font-size="${n(sfs)}" font-weight="bold" fill="${INK}" text-anchor="middle" letter-spacing="1">${esc(speaker.toUpperCase())}</text>`;
  }
  return `<g>${t}</g>`;
}

function captionSvg(w: number, h: number, text: string, layout: FrameLayout): string {
  const fs = h * layout.caption.fontSize;
  const { box, text: t } = captionBox(layout, text);
  const x = w * box.x0;
  const y = h * box.y0;
  const bw = w * (box.x1 - box.x0);
  const bh = h * (box.y1 - box.y0);
  const sw = Math.max(2, fs * 0.14);
  // Samolepka: stín, krémová plocha s tlustým obrysem a žlutý proužek vlevo.
  return `<g><rect x="${n(x + sw)}" y="${n(y + sw * 1.4)}" width="${n(bw)}" height="${n(bh)}" rx="${n(fs * 0.5)}" fill="${INK}" opacity="0.35"/>
    <rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" rx="${n(fs * 0.5)}" fill="${PAPER}" stroke="${INK}" stroke-width="${n(sw)}"/>
    <rect x="${n(x + sw / 2)}" y="${n(y + sw / 2)}" width="${n(fs * 0.45)}" height="${n(bh - sw)}" rx="${n(fs * 0.2)}" fill="#f4c430"/>
    <text x="${n(x + fs * 0.9)}" y="${n(y + fs * 1.3)}" font-size="${n(fs)}" font-weight="bold" fill="${INK}">${esc(t)}</text></g>`;
}

function cornerBoardSvg(w: number, h: number, b: Board, layout: FrameLayout): string {
  const m = measureCornerBoard(layout, b);
  const fs = h * layout.corner.fontSize;
  const lh = fs * 1.45;
  const x = w * m.box.x0;
  const y = h * m.box.y0;
  const bw = w * (m.box.x1 - m.box.x0);
  const bh = h * (m.box.y1 - m.box.y0);
  const sw = Math.max(2, fs * 0.16);
  let rows = "";
  for (const row of m.rows) {
    const ry = h * row.y;
    row.lines.forEach((l, i) => {
      rows += `<text x="${n(x + fs * 0.9)}" y="${n(ry + i * lh)}" font-size="${n(fs)}" fill="${row.tone === "muted" ? TONE.muted : INK}">${esc(l)}</text>`;
    });
    if (row.value) rows += `<text x="${n(x + bw - fs * 0.9)}" y="${n(ry)}" font-size="${n(fs)}" font-weight="bold" fill="${TONE[row.tone ?? "muted"]}" text-anchor="end">${esc(row.value)}</text>`;
  }
  // Hlavička jako modrý pruh mantinelu, tělo krémové s tlustým obrysem.
  const headH = fs * 2.15;
  return `<g><rect x="${n(x + sw)}" y="${n(y + sw * 1.4)}" width="${n(bw)}" height="${n(bh)}" rx="${n(fs * 0.6)}" fill="${INK}" opacity="0.35"/>
    <rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" rx="${n(fs * 0.6)}" fill="${PAPER}"/>
    <path d="M${n(x)},${n(y + headH)} V${n(y + fs * 0.6)} Q${n(x)},${n(y)} ${n(x + fs * 0.6)},${n(y)} H${n(x + bw - fs * 0.6)} Q${n(x + bw)},${n(y)} ${n(x + bw)},${n(y + fs * 0.6)} V${n(y + headH)} Z" fill="#2f6fbf"/>
    <rect x="${n(x)}" y="${n(y)}" width="${n(bw)}" height="${n(bh)}" rx="${n(fs * 0.6)}" fill="none" stroke="${INK}" stroke-width="${n(sw)}"/>
    <text x="${n(x + fs * 0.9)}" y="${n(y + fs * 1.6)}" font-size="${n(fs * 1.05)}" font-weight="bold" fill="#fff">${esc(m.title)}</text>${rows}</g>`;
}

/** Vykreslí prvky celoobrazovkové tabule spočítané v layout.ts. */
function opsSvg(w: number, h: number, ops: DrawOps): string {
  let out = "";
  for (const r of ops.rects) {
    out += `<rect x="${n(w * r.box.x0)}" y="${n(h * r.box.y0)}" width="${n(w * (r.box.x1 - r.box.x0))}" height="${n(h * (r.box.y1 - r.box.y0))}" rx="${n(h * r.rx)}" fill="${r.fill}"${r.opacity !== undefined ? ` opacity="${r.opacity}"` : ""}${r.stroke ? ` stroke="${r.stroke}" stroke-width="${n(Math.max(3, h * 0.006))}"` : ""}/>`;
  }
  for (const c of ops.circles) out += `<circle cx="${n(w * c.cx)}" cy="${n(h * c.cy)}" r="${n(h * c.r)}" fill="${c.fill}"/>`;
  for (const t of ops.texts) {
    if (!t.text) continue;
    out += `<text x="${n(w * t.x)}" y="${n(h * t.y)}" font-size="${n(h * t.size)}"${t.bold ? ` font-weight="bold"` : ""}${t.italic ? ` font-style="italic"` : ""} fill="${t.fill}" text-anchor="${t.anchor}"${t.outline ? ` stroke="#14111f" stroke-width="${n(h * t.size * 0.2)}" stroke-linejoin="round" paint-order="stroke"` : ""}>${esc(t.text)}</text>`;
  }
  return `<g>${out}</g>`;
}


// ── přechod mezi scénami (stinger) ───────────────────────────────────────────

/**
 * Pruh v klubových barvách, který přejede přes obraz zprava doleva. `p` = 0…1 přes celý přechod;
 * v p = 0,5 (střih) zakrývá celý obraz, takže střih není vidět.
 */
export function stingerSvg(w: number, h: number, p: number, label = "HC OFFSIDE"): string {
  const e = p * p * (3 - 2 * p);
  const cx = w * (0.5 + 3 * (0.5 - e));
  const hw = w * 0.85;
  const sk = w * 0.15;
  const poly = (o: number, inset: number) =>
    `${n(cx - hw + sk + o + inset)},0 ${n(cx + hw + sk + o - inset)},0 ${n(cx + hw - sk + o - inset)},${h} ${n(cx - hw - sk + o + inset)},${h}`;
  const stripe = w * 0.035;
  const fs = h * 0.13;
  return `<g><polygon points="${poly(0, 0)}" fill="#f4c430"/><polygon points="${poly(0, stripe)}" fill="${INK}"/><polygon points="${poly(0, stripe * 1.35)}" fill="#2f6fbf"/>
    <polygon points="${poly(0, stripe * 3.2)}" fill="#3b82d6"/>
    <circle cx="${n(cx)}" cy="${n(h * 0.42)}" r="${n(h * 0.1)}" fill="${INK}" stroke="#fff" stroke-width="${n(h * 0.012)}"/>
    <ellipse cx="${n(cx)}" cy="${n(h * 0.4)}" rx="${n(h * 0.065)}" ry="${n(h * 0.025)}" fill="#3a3a48"/>
    <text x="${n(cx)}" y="${n(h * 0.66)}" font-size="${n(fs)}" font-weight="bold" fill="#fff" text-anchor="middle" stroke="${INK}" stroke-width="${n(fs * 0.16)}" stroke-linejoin="round" paint-order="stroke" font-style="italic">${esc(label)}</text></g>`;
}
