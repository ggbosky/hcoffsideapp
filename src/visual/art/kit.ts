import type { Expression } from "../../domain";

/*
 * Společné stavební kameny vestavěné kresby (plochý „kreslený“ styl s tmavým obrysem).
 * Vše je čisté SVG – žádné soubory, žádné API.
 */

export const INK = "#1b1830";
export const r2 = (v: number) => Math.round(v * 100) / 100;

/** Deterministický generátor čísel podle textu (stejná postava / lokace = vždy stejný vzhled). */
export function seeded(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/**
 * resvg spadne (panic v geom.rs), když prvek s atributem `opacity` leží celý mimo plátno
 * – a při ořezu „cover“ (svislé video) to u pozadí nastává. `opacity` proto převádíme na
 * `fill-opacity` + `stroke-opacity`, které vrstvu nevytváří. Skupiny (`<g>`) se nemění.
 */
export function flattenOpacity(svg: string): string {
  return svg.replace(/<(path|rect|ellipse|circle|text|line|polygon)\b[^>]*>/g, (tag) => tag.replace(/(?<![-\w])opacity="([^"]+)"/, 'fill-opacity="$1" stroke-opacity="$1"'));
}

// ── barvy ────────────────────────────────────────────────────────────────────

function parseHex(hex: string): [number, number, number] {
  let h = hex.replace("#", "");
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  const v = parseInt(h.slice(0, 6), 16);
  return Number.isFinite(v) ? [(v >> 16) & 255, (v >> 8) & 255, v & 255] : [128, 128, 128];
}
const toHex = (r: number, g: number, b: number) => "#" + [r, g, b].map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("");

/** Zesvětlí (amount > 0) nebo ztmaví (amount < 0) barvu; amount ∈ <-1, 1>. */
export function shade(hex: string, amount: number): string {
  const [r, g, b] = parseHex(hex);
  const t = amount < 0 ? 0 : 255;
  const p = Math.abs(amount);
  return toHex(r + (t - r) * p, g + (t - g) * p, b + (t - b) * p);
}

export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = parseHex(a);
  const [r2_, g2, b2] = parseHex(b);
  return toHex(r1 + (r2_ - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex);
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
}

export function isHex(v: string | undefined): v is string {
  return typeof v === "string" && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v.trim());
}

// ── tvary ────────────────────────────────────────────────────────────────────

/** Tvar s tmavým obrysem. */
export function shape(inner: string, fill: string, opts: { sw?: number; stroke?: string; extra?: string } = {}): string {
  const { sw = 6, stroke = INK, extra = "" } = opts;
  return inner.replace(/\/>$/, ` fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round" ${extra}/>`);
}

export const rect = (x: number, y: number, w: number, h: number, rx = 0) => `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${r2(rx)}"/>`;
export const ellipse = (cx: number, cy: number, rx: number, ry: number) => `<ellipse cx="${r2(cx)}" cy="${r2(cy)}" rx="${r2(rx)}" ry="${r2(ry)}"/>`;
export const circle = (cx: number, cy: number, r: number) => `<circle cx="${r2(cx)}" cy="${r2(cy)}" r="${r2(r)}"/>`;
export const path = (d: string) => `<path d="${d}"/>`;

/** Silná čára (ruka, noha) s obrysem: dva tahy přes sebe. */
export function limb(d: string, color: string, width: number, ink = INK): string {
  return `<path d="${d}" fill="none" stroke="${ink}" stroke-width="${width + 12}" stroke-linecap="round" stroke-linejoin="round"/><path d="${d}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
}

// ── póza (ruce podle výrazu) ────────────────────────────────────────────────

export interface Pose {
  /** Cesta paže od ramene k ruce; levá = vlevo na obrázku. */
  left: string;
  right: string;
  /** Poloha dlaní (pro rekvizity a rukavice). */
  handL: [number, number];
  handR: [number, number];
}

export function poseFor(expression: Expression, shoulderY = 448, spread = 138): Pose {
  const sx = spread; // vzdálenost ramene od osy
  const L = 300 - sx;
  const R = 300 + sx;
  const y = shoulderY;
  const mk = (side: -1 | 1, mid: [number, number], hand: [number, number]) => {
    const sxp = 300 + side * sx;
    return { d: `M${sxp} ${y} Q${mid[0]} ${mid[1]} ${hand[0]} ${hand[1]}`, hand };
  };
  let l: ReturnType<typeof mk>;
  let r: ReturnType<typeof mk>;
  switch (expression) {
    case "talking":
      l = mk(-1, [L - 48, y + 100], [L - 20, y + 205]);
      r = mk(1, [R + 92, y + 70], [R + 70, y - 55]);
      break;
    case "surprised":
      l = mk(-1, [L - 90, y + 40], [L - 78, y - 80]);
      r = mk(1, [R + 90, y + 40], [R + 78, y - 80]);
      break;
    case "happy":
      l = mk(-1, [L - 55, y + 100], [L - 30, y + 200]);
      r = mk(1, [R + 100, y + 20], [R + 92, y - 105]);
      break;
    case "angry":
      l = mk(-1, [L - 70, y + 70], [L + 22, y + 165]);
      r = mk(1, [R + 70, y + 70], [R - 22, y + 165]);
      break;
    case "worried":
      l = mk(-1, [L - 10, y + 150], [L + 98, y + 100]);
      r = mk(1, [R + 10, y + 150], [R - 98, y + 100]);
      break;
    case "sad":
    case "tired":
      l = mk(-1, [L - 12, y + 120], [L + 8, y + 232]);
      r = mk(1, [R + 12, y + 120], [R - 8, y + 232]);
      break;
    default:
      l = mk(-1, [L - 42, y + 110], [L - 22, y + 215]);
      r = mk(1, [R + 42, y + 110], [R + 22, y + 215]);
  }
  return { left: l.d, right: r.d, handL: l.hand, handR: r.hand };
}

// ── obličej ──────────────────────────────────────────────────────────────────

export interface FaceOpts {
  cx?: number;
  cy?: number;
  /** Rozestup očí od osy. */
  eyeGap?: number;
  eyeColor?: string;
  browColor?: string;
  browWidth?: number;
  /** Žádné oči (brýle / sluneční brýle je kreslí postava sama). */
  hideEyes?: boolean;
  /** Trvale zamračený (správce): neutrální obočí lehce dolů. */
  scowl?: boolean;
  lipColor?: string;
  eyelash?: boolean;
  mouthY?: number;
  /** Šířka úst. */
  mouthW?: number;
  /** Velikost očí (1 = malé, 1.3 výchozí „kreslené“). */
  eyeScale?: number;
}

/**
 * Oči, obočí a ústa podle výrazu. Hlava je kolem (300, 230); `cy` je výška očí.
 */
/**
 * Zavřená pusa při mluvení (lip-sync střídá otevřenou a tuto). Nastavuje se jen po dobu
 * synchronního kreslení jedné postavy – viz characterSprite(…, { mouthClosed }).
 */
let mouthClosed = false;
export function withClosedMouth<T>(closed: boolean, fn: () => T): T {
  const prev = mouthClosed;
  mouthClosed = closed;
  try {
    return fn();
  } finally {
    mouthClosed = prev;
  }
}

export function faceFeatures(e: Expression, o: FaceOpts = {}): string {
  const cx = o.cx ?? 300;
  const ey = o.cy ?? 226;
  const gap = o.eyeGap ?? 52;
  const brow = o.browColor ?? INK;
  const bw = o.browWidth ?? 11;
  const lip = o.lipColor ?? "#8a2f3b";
  const my = o.mouthY ?? 305;
  const mw = o.mouthW ?? 38;
  const xl = cx - gap;
  const xr = cx + gap;
  const line = (d: string, w = bw, c = brow) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;

  // oči
  let eyes = "";
  if (!o.hideEyes) {
    const S = o.eyeScale ?? 1.3;
    const white = (x: number, y: number, rx: number, ry: number, px = 0, py = 0, pr = 11) =>
      `<ellipse cx="${x}" cy="${y}" rx="${r2(rx * S)}" ry="${r2(ry * S)}" fill="#fff" stroke="${INK}" stroke-width="4.5"/><circle cx="${r2(x + px * S)}" cy="${r2(y + py * S)}" r="${r2(pr * S)}" fill="${o.eyeColor ?? INK}"/><circle cx="${r2(x + (px + pr * 0.35) * S)}" cy="${r2(y + (py - pr * 0.4) * S)}" r="${r2(pr * S * 0.32)}" fill="#fff"/>`;
    switch (e) {
      case "surprised":
        eyes = white(xl, ey - 2, 21, 26, 0, 0, 9) + white(xr, ey - 2, 21, 26, 0, 0, 9);
        break;
      case "tired":
        eyes =
          white(xl, ey + 4, 19, 14, 0, 3, 9) +
          white(xr, ey + 4, 19, 14, 0, 3, 9) +
          line(`M${xl - 24} ${ey - 2} Q${xl} ${ey + 8} ${xl + 24} ${ey - 2}`, 7, INK) +
          line(`M${xr - 24} ${ey - 2} Q${xr} ${ey + 8} ${xr + 24} ${ey - 2}`, 7, INK) +
          line(`M${xl - 16} ${ey + 28} Q${xl} ${ey + 36} ${xl + 16} ${ey + 28}`, 4, "#00000040") +
          line(`M${xr - 16} ${ey + 28} Q${xr} ${ey + 36} ${xr + 16} ${ey + 28}`, 4, "#00000040");
        break;
      case "happy":
        eyes = line(`M${xl - 20} ${ey + 8} Q${xl} ${ey - 16} ${xl + 20} ${ey + 8}`, 9, INK) + line(`M${xr - 20} ${ey + 8} Q${xr} ${ey - 16} ${xr + 20} ${ey + 8}`, 9, INK);
        break;
      case "angry":
        eyes = white(xl, ey + 2, 18, 15, 3, 2, 9) + white(xr, ey + 2, 18, 15, -3, 2, 9);
        break;
      case "worried":
        eyes = white(xl, ey, 20, 22, 2, -2, 10) + white(xr, ey, 20, 22, -2, -2, 10);
        break;
      case "sad":
        eyes = white(xl, ey + 2, 18, 19, 0, 4, 10) + white(xr, ey + 2, 18, 19, 0, 4, 10) + `<path d="M${xr + 14} ${ey + 22} q4 14 -2 20 q-8 -8 2 -20z" fill="#7fc4ff" stroke="#3d7fb8" stroke-width="2"/>`;
        break;
      case "talking":
        eyes = white(xl, ey, 19, 21, 2, 1, 10) + white(xr, ey, 19, 21, 2, 1, 10);
        break;
      default:
        eyes = white(xl, ey, 18, 20, 0, 1, 10) + white(xr, ey, 18, 20, 0, 1, 10);
    }
    if (o.eyelash) {
      eyes += line(`M${xl - 22} ${ey - 8} l-8 -8`, 5, INK) + line(`M${xr + 22} ${ey - 8} l8 -8`, 5, INK);
    }
  }

  // obočí
  const by = ey - 36;
  const browsByExpr: Record<Expression, string> = {
    neutral: o.scowl ? line(`M${xl - 28} ${by - 4} L${xl + 24} ${by + 12}`) + line(`M${xr + 28} ${by - 4} L${xr - 24} ${by + 12}`) : line(`M${xl - 26} ${by + 2} Q${xl} ${by - 8} ${xl + 26} ${by + 2}`) + line(`M${xr - 26} ${by + 2} Q${xr} ${by - 8} ${xr + 26} ${by + 2}`),
    talking: line(`M${xl - 26} ${by - 2} Q${xl} ${by - 14} ${xl + 26} ${by - 2}`) + line(`M${xr - 26} ${by - 8} Q${xr} ${by - 18} ${xr + 26} ${by - 4}`),
    surprised: line(`M${xl - 26} ${by - 14} Q${xl} ${by - 32} ${xl + 26} ${by - 14}`) + line(`M${xr - 26} ${by - 14} Q${xr} ${by - 32} ${xr + 26} ${by - 14}`),
    tired: line(`M${xl - 26} ${by + 8} Q${xl} ${by + 10} ${xl + 26} ${by + 14}`) + line(`M${xr - 26} ${by + 14} Q${xr} ${by + 10} ${xr + 26} ${by + 8}`),
    happy: line(`M${xl - 26} ${by - 4} Q${xl} ${by - 20} ${xl + 26} ${by - 4}`) + line(`M${xr - 26} ${by - 4} Q${xr} ${by - 20} ${xr + 26} ${by - 4}`),
    angry: line(`M${xl - 30} ${by - 12} L${xl + 26} ${by + 20}`, bw + 3) + line(`M${xr + 30} ${by - 12} L${xr - 26} ${by + 20}`, bw + 3),
    worried: line(`M${xl - 26} ${by + 14} L${xl + 26} ${by - 8}`) + line(`M${xr + 26} ${by + 14} L${xr - 26} ${by - 8}`),
    sad: line(`M${xl - 26} ${by + 14} L${xl + 26} ${by - 4}`) + line(`M${xr + 26} ${by + 14} L${xr - 26} ${by - 4}`),
  };

  // ústa
  const tooth = `fill="#fff" stroke="${INK}" stroke-width="3"`;
  const mouths: Record<Expression, string> = {
    neutral: o.scowl ? line(`M${cx - mw * 0.8} ${my + 8} Q${cx} ${my - 8} ${cx + mw * 0.8} ${my + 8}`, 8, INK) : line(`M${cx - mw * 0.8} ${my} Q${cx} ${my + 8} ${cx + mw * 0.8} ${my}`, 8, INK),
    talking: `<path d="M${cx - mw} ${my - 8} Q${cx} ${my - 14} ${cx + mw} ${my - 8} Q${cx + mw * 0.9} ${my + 40} ${cx} ${my + 42} Q${cx - mw * 0.9} ${my + 40} ${cx - mw} ${my - 8}Z" fill="${lip}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/><path d="M${cx - mw * 0.6} ${my + 26} Q${cx} ${my + 14} ${cx + mw * 0.6} ${my + 26} Q${cx} ${my + 40} ${cx - mw * 0.6} ${my + 26}Z" fill="#e8737f"/><path d="M${cx - mw * 0.78} ${my - 6} Q${cx} ${my - 12} ${cx + mw * 0.78} ${my - 6} L${cx + mw * 0.7} ${my + 4} Q${cx} ${my} ${cx - mw * 0.7} ${my + 4}Z" ${tooth}/>`,
    surprised: `<ellipse cx="${cx}" cy="${my + 12}" rx="${r2(mw * 0.45)}" ry="${r2(mw * 0.62)}" fill="${lip}" stroke="${INK}" stroke-width="5"/><ellipse cx="${cx}" cy="${my + 24}" rx="${r2(mw * 0.28)}" ry="${r2(mw * 0.2)}" fill="#e8737f"/>`,
    tired: line(`M${cx - mw * 0.7} ${my + 6} Q${cx - mw * 0.2} ${my - 4} ${cx} ${my + 6} Q${cx + mw * 0.3} ${my + 14} ${cx + mw * 0.7} ${my + 4}`, 7, INK),
    happy: `<path d="M${cx - mw * 1.1} ${my - 10} Q${cx} ${my + 52} ${cx + mw * 1.1} ${my - 10}Z" fill="${lip}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/><path d="M${cx - mw * 0.9} ${my - 6} Q${cx} ${my + 8} ${cx + mw * 0.9} ${my - 6}Z" fill="#fff"/><path d="M${cx - mw * 0.5} ${my + 24} Q${cx} ${my + 12} ${cx + mw * 0.5} ${my + 24} Q${cx} ${my + 40} ${cx - mw * 0.5} ${my + 24}Z" fill="#e8737f"/>`,
    angry: `<path d="M${cx - mw * 0.9} ${my + 14} Q${cx - mw * 0.4} ${my - 8} ${cx} ${my + 2} Q${cx + mw * 0.4} ${my - 8} ${cx + mw * 0.9} ${my + 14} Q${cx} ${my + 26} ${cx - mw * 0.9} ${my + 14}Z" fill="${lip}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/><path d="M${cx - mw * 0.55} ${my + 8} L${cx + mw * 0.55} ${my + 8}" stroke="#fff" stroke-width="7" stroke-linecap="round"/>`,
    worried: line(`M${cx - mw * 0.7} ${my + 12} Q${cx - mw * 0.35} ${my - 2} ${cx} ${my + 10} Q${cx + mw * 0.35} ${my - 2} ${cx + mw * 0.7} ${my + 12}`, 7, INK),
    sad: line(`M${cx - mw * 0.8} ${my + 16} Q${cx} ${my - 12} ${cx + mw * 0.8} ${my + 16}`, 8, INK),
  };
  // Mluvení se zavřenou pusou: rty u sebe, jen tmavá škvírka (mezi slabikami).
  const closed = `<path d="M${cx - mw * 0.85} ${my + 4} Q${cx} ${my - 6} ${cx + mw * 0.85} ${my + 4} Q${cx} ${my + 16} ${cx - mw * 0.85} ${my + 4}Z" fill="${lip}" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/>`;
  const mouth = mouthClosed && e === "talking" ? closed : mouths[e];
  return eyes + (brow === "none" ? "" : browsByExpr[e]) + mouth;
}

// ── bublina nálady kolem hlavy (efekt, zvýrazní emoci i na malé velikosti) ────

export function moodFx(e: Expression, cx = 300, top = 70): string {
  const stroke = `stroke="${INK}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"`;
  switch (e) {
    case "surprised":
      return `<g ${stroke} fill="none"><path d="M${cx + 126} ${top + 40} l30 -22 M${cx + 138} ${top + 76} l38 -6 M${cx - 126} ${top + 40} l-30 -22 M${cx - 138} ${top + 76} l-38 -6"/></g>`;
    case "angry":
      return `<g ${stroke} fill="#e63946"><path d="M${cx + 112} ${top + 18} l16 18 l-6 -22 l22 8 l-14 -16 l20 -6 l-26 -2 l8 -18z"/></g>`;
    case "worried":
      return `<path d="M${cx + 128} ${top + 52} q10 18 0 30 q-14 -8 0 -30z" fill="#9ad5ff" ${stroke}/>`;
    case "tired":
      return `<g fill="#cfd8ec" ${stroke}><text x="${cx + 120}" y="${top + 34}" font-size="40" font-weight="bold" font-family="DejaVu Sans" stroke="none" fill="#cfd8ec">z</text><text x="${cx + 150}" y="${top + 6}" font-size="30" font-weight="bold" font-family="DejaVu Sans" stroke="none" fill="#cfd8ec">z</text></g>`;
    case "happy":
      return `<path d="M${cx + 150} ${top + 20} l7 17 l18 2 l-14 12 l4 18 l-15 -10 l-15 10 l4 -18 l-14 -12 l18 -2z" fill="#ffd166" ${stroke}/>`;
    default:
      return "";
  }
}
