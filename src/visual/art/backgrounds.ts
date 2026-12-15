import type { Location } from "../../domain";
import { flattenOpacity, isHex, mix, r2, seeded, shade } from "./kit";

/*
 * Vestavěná pozadí lokací 1920×1080: plochá kresba ve stejném stylu jako postavy.
 * Podlaha začíná kolem 62 % výšky, postavy stojí zhruba na 86–97 % výšky obrazu.
 */

const W = 1920;
const H = 1080;

class Ctx {
  private n = 0;
  defs = "";
  id(prefix: string) {
    return `${prefix}${++this.n}`;
  }
  linear(stops: [number, string, number?][], x1 = 0, y1 = 0, x2 = 0, y2 = 1) {
    const id = this.id("g");
    this.defs += `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a !== undefined ? ` stop-opacity="${a}"` : ""}/>`).join("")}</linearGradient>`;
    return `url(#${id})`;
  }
  radial(stops: [number, string, number?][], cx = 0.5, cy = 0.5, r = 0.5) {
    const id = this.id("r");
    this.defs += `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}">${stops.map(([o, c, a]) => `<stop offset="${o}" stop-color="${c}"${a !== undefined ? ` stop-opacity="${a}"` : ""}/>`).join("")}</radialGradient>`;
    return `url(#${id})`;
  }
  /** Měkká záře (světlo, lampa). */
  glow(cx: number, cy: number, rx: number, ry: number, color: string, opacity = 0.5) {
    const g = this.radial([[0, color, opacity], [1, color, 0]]);
    return `<ellipse cx="${r2(cx)}" cy="${r2(cy)}" rx="${r2(rx)}" ry="${r2(ry)}" fill="${g}"/>`;
  }
  /** Kužel světla z lampy. */
  cone(x: number, y: number, topW: number, botW: number, h: number, color: string, opacity = 0.25) {
    const g = this.linear([[0, color, opacity], [1, color, 0]]);
    return `<path d="M${r2(x - topW / 2)} ${y} L${r2(x + topW / 2)} ${y} L${r2(x + botW / 2)} ${y + h} L${r2(x - botW / 2)} ${y + h}Z" fill="${g}"/>`;
  }
}

const rc = (x: number, y: number, w: number, h: number, fill: string, rx = 0, extra = "") => `<rect x="${r2(x)}" y="${r2(y)}" width="${r2(w)}" height="${r2(h)}" rx="${rx}" fill="${fill}" ${extra}/>`;
const ln = (x1: number, y1: number, x2: number, y2: number, c: string, w = 3, o = 1) => `<path d="M${r2(x1)} ${r2(y1)} L${r2(x2)} ${r2(y2)}" stroke="${c}" stroke-width="${w}" stroke-linecap="round" opacity="${o}"/>`;
const INKB = "#14111f";

function wrap(c: Ctx, body: string, w: number, h: number): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" font-family="DejaVu Sans"><defs>${c.defs}</defs>${flattenOpacity(body)}</svg>`;
}

// ── Zimní stadion ────────────────────────────────────────────────────────────

function stadium(c: Ctx, pal: string[]): string {
  const [wall0 = "#16324f", wall1 = "#3f88c5"] = pal;
  const r = seeded("stadion");
  const wallG = c.linear([[0, shade(wall0, -0.35)], [0.6, wall0], [1, mix(wall0, wall1, 0.5)]]);
  const iceG = c.linear([[0, "#cfe6f2"], [1, "#eef7fb"]]);
  let s = rc(0, 0, W, H, wallG);
  // střešní vazníky
  for (let i = -1; i < 9; i++) {
    const x = i * 260 + 60;
    s += `<path d="M${x} 0 L${x + 130} 190 L${x + 260} 0" fill="none" stroke="#10202f" stroke-width="22"/>`;
    s += `<path d="M${x + 130} 190 L${x + 130} 0 M${x + 60} 95 L${x + 200} 95" stroke="#10202f" stroke-width="10" opacity="0.8"/>`;
  }
  s += rc(0, 0, W, 54, "#0c1823");
  // světla a záře
  for (const lx of [330, 960, 1590]) {
    s += c.cone(lx, 60, 70, 520, 600, "#fff3c4", 0.2);
    s += c.glow(lx, 60, 160, 90, "#fff3c4", 0.7);
    s += `<path d="M${lx - 36} 54 L${lx + 36} 54 L${lx + 26} 78 L${lx - 26} 78Z" fill="#e8dcae" stroke="${INKB}" stroke-width="4"/>`;
  }
  // olupující se omítka a skvrny na zdi
  for (let i = 0; i < 14; i++) {
    const x = r() * W;
    const y = 220 + r() * 220;
    s += `<ellipse cx="${r2(x)}" cy="${r2(y)}" rx="${r2(40 + r() * 90)}" ry="${r2(20 + r() * 40)}" fill="#0b1a28" opacity="${r2(0.08 + r() * 0.1)}"/>`;
  }
  // tribuna – dřevěné lavice vlevo a vpravo
  const stand = (x0: number, dir: 1 | -1) => {
    let t = "";
    for (let k = 0; k < 5; k++) {
      const y = 330 + k * 46;
      const len = 380 - k * 22;
      const x = dir === 1 ? x0 : x0 - len;
      t += rc(x, y, len, 30, k % 2 ? "#6b4a2a" : "#7a5632", 4, `stroke="${INKB}" stroke-width="3"`);
      t += rc(x, y + 30, len, 12, "#3b2a18", 0);
    }
    return t;
  };
  s += stand(0, 1) + stand(W, -1);
  // zábradlí / mantinel
  s += rc(0, 560, W, 40, "#f1f3f5");
  s += rc(0, 600, W, 84, "#e9ecef");
  s += rc(0, 640, W, 26, "#c9302c");
  s += rc(0, 556, W, 8, "#b8c0c8");
  // plexisklo nad mantinelem
  s += `<path d="M0 420 H${W} V556 H0Z" fill="#cfe9ff" opacity="0.07"/>`;
  for (let x = 0; x <= W; x += 240) s += ln(x, 420, x, 556, "#9fb7c9", 5, 0.5);
  // starý ručně malovaný nápis na zdi
  s += `<text x="960" y="396" font-size="62" font-weight="bold" fill="#e6e1c8" opacity="0.7" text-anchor="middle" letter-spacing="12">HC OFFSIDE</text>`;
  // světelná tabule
  s += rc(760, 120, 400, 150, "#1b1f27", 14, `stroke="${INKB}" stroke-width="6"`);
  s += `<text x="960" y="226" font-size="110" font-weight="bold" fill="#ffb84d" text-anchor="middle" opacity="0.9">0 : 0</text>`;
  s += ln(860, 54, 860, 120, "#10202f", 6) + ln(1060, 54, 1060, 120, "#10202f", 6);
  // led
  s += rc(0, 684, W, H - 684, iceG);
  s += c.glow(960, 800, 900, 160, "#ffffff", 0.55);
  s += `<path d="M0 684 H${W}" stroke="#aac4d6" stroke-width="5"/>`;
  s += `<rect x="0" y="690" width="${W}" height="6" fill="#0b2a44" opacity="0.18"/>`;
  s += `<path d="M0 790 H${W}" stroke="#d63a3a" stroke-width="14" opacity="0.55"/><path d="M0 900 H${W}" stroke="#2f6fbf" stroke-width="14" opacity="0.35"/>`;
  for (let i = 0; i < 22; i++) {
    const x1 = r() * W;
    const y1 = 710 + r() * 340;
    s += `<path d="M${r2(x1)} ${r2(y1)} q${r2(80 + r() * 200)} ${r2(-12 + r() * 24)} ${r2(160 + r() * 280)} ${r2(r() * 30 - 15)}" stroke="#9fb9cb" stroke-width="${r2(1.5 + r() * 2)}" fill="none" opacity="${r2(0.35 + r() * 0.3)}"/>`;
  }
  // děravá střecha – kbelík a kapky
  s += `<path d="M1480 54 q-6 60 0 120" stroke="#9fd3ff" stroke-width="4" opacity="0.6" fill="none" stroke-dasharray="10 14"/>`;
  s += `<path d="M1440 880 L1456 960 L1520 960 L1536 880Z" fill="#8d99ae" stroke="${INKB}" stroke-width="5"/><ellipse cx="1488" cy="880" rx="48" ry="12" fill="#4f6d85" stroke="${INKB}" stroke-width="5"/><ellipse cx="1488" cy="884" rx="34" ry="7" fill="#9fd3ff" opacity="0.8"/>`;
  s += `<ellipse cx="1488" cy="966" rx="86" ry="14" fill="#9fd3ff" opacity="0.25"/>`;
  return s;
}

// ── Šatna ───────────────────────────────────────────────────────────────────

function lockerRoom(c: Ctx, pal: string[]): string {
  const [tile = "#2d6a4f", tileLight = "#95d5b2", cream = "#e9d8a6"] = pal;
  let s = rc(0, 0, W, H, c.linear([[0, shade(cream, -0.05)], [1, shade(cream, -0.25)]]));
  // dlaždice
  s += rc(0, 430, W, 270, tile);
  for (let y = 430; y < 700; y += 54) s += ln(0, y, W, y, shade(tile, -0.3), 3, 0.7);
  for (let x = 0; x < W; x += 54) s += ln(x, 430, x, 700, shade(tile, -0.3), 3, 0.45);
  s += rc(0, 424, W, 14, tileLight);
  // podlaha
  s += rc(0, 700, W, H - 700, c.linear([[0, "#7a8083"], [1, "#4e5356"]]));
  for (let x = -200; x < W + 200; x += 130) s += ln(x + (x - 960) * 0.35, 1080, x * 0.85 + 960 * 0.15, 700, "#3d4144", 3, 0.7);
  for (let y = 740; y < H; y += 70) s += ln(0, y, W, y, "#3d4144", 3, 0.5);
  // skříňky vlevo a vpravo
  const lockers = (x0: number, n: number, doorsOpen: number[]) => {
    let t = "";
    for (let i = 0; i < n; i++) {
      const x = x0 + i * 118;
      t += rc(x, 190, 112, 530, i % 2 ? "#5d7a8c" : "#4f6b7c", 6, `stroke="${INKB}" stroke-width="5"`);
      if (doorsOpen.includes(i)) {
        t += rc(x + 8, 210, 96, 500, "#26343d", 4);
        t += `<path d="M${x + 22} 260 L${x + 90} 260 M${x + 30} 260 q22 40 44 0" stroke="#aab" stroke-width="5" fill="none"/>`;
        t += rc(x + 20, 330, 74, 150, "#e63946", 8, `stroke="${INKB}" stroke-width="4"`);
        t += `<text x="${x + 57}" y="430" font-size="54" font-weight="bold" fill="#fff" text-anchor="middle">${i + 2}</text>`;
      } else {
        for (let k = 0; k < 4; k++) t += ln(x + 24, 232 + k * 14, x + 88, 232 + k * 14, "#2d4250", 6);
        t += rc(x + 78, 430, 14, 38, "#cfd6dd", 5, `stroke="${INKB}" stroke-width="3"`);
        t += rc(x + 10, 640, 92, 8, "#00000030", 0);
      }
    }
    return t;
  };
  s += lockers(20, 4, [1]);
  s += lockers(W - 20 - 4 * 118, 4, [2]);
  // taktická tabule
  s += rc(700, 230, 520, 300, "#f6f4ea", 10, `stroke="#7a5632" stroke-width="14"`);
  s += rc(700, 520, 520, 0, "none");
  s += `<path d="M740 270 H1180 M740 500 H1180" stroke="#cfd9cf" stroke-width="3"/>`;
  s += `<path d="M960 262 V508" stroke="#d63a3a" stroke-width="5" opacity="0.7"/><circle cx="960" cy="385" r="60" fill="none" stroke="#2f6fbf" stroke-width="5" opacity="0.6"/>`;
  const X = (x: number, y: number) => `<path d="M${x - 14} ${y - 14} L${x + 14} ${y + 14} M${x + 14} ${y - 14} L${x - 14} ${y + 14}" stroke="#d63a3a" stroke-width="8" stroke-linecap="round"/>`;
  const O = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="14" fill="none" stroke="#1d3557" stroke-width="8"/>`;
  s += X(800, 330) + X(860, 440) + X(1060, 320) + O(900, 330) + O(1000, 420) + O(1110, 440) + O(1130, 320);
  s += `<path d="M806 338 Q860 380 892 340" stroke="#1d3557" stroke-width="5" fill="none" stroke-dasharray="12 10"/><path d="M1020 410 Q1060 360 1104 332" stroke="#d63a3a" stroke-width="5" fill="none" stroke-dasharray="12 10"/>`;
  s += rc(700, 540, 520, 22, "#7a5632", 4);
  // lavice a hokejky
  s += rc(520, 770, 880, 40, "#b08457", 8, `stroke="${INKB}" stroke-width="5"`);
  s += rc(560, 810, 24, 110, "#6b4a2a", 4) + rc(1336, 810, 24, 110, "#6b4a2a", 4);
  s += `<path d="M1470 330 L1500 760 L1546 774" fill="none" stroke="#d9b27a" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/><path d="M1506 330 L1532 740 L1578 756" fill="none" stroke="#c99a63" stroke-width="16" stroke-linecap="round" stroke-linejoin="round"/>`;
  // lampa
  s += c.cone(960, 0, 120, 700, 860, "#fff6cc", 0.18);
  s += rc(840, 0, 240, 26, "#d8d4c0", 0) + rc(870, 26, 180, 14, "#fffbe0", 4);
  s += c.glow(960, 60, 340, 130, "#fffbe0", 0.6);
  return s;
}

// ── Hospoda Modrá čára ──────────────────────────────────────────────────────

function pub(c: Ctx, pal: string[]): string {
  const [wood = "#6f4518", wood2 = "#c08552"] = pal;
  let s = rc(0, 0, W, H, c.linear([[0, shade(wood, -0.4)], [1, shade(wood, -0.1)]]));
  // dřevěný obklad
  for (let x = 0; x < W; x += 96) s += ln(x, 0, x, 660, shade(wood, -0.5), 4, 0.5);
  s += rc(0, 560, W, 100, shade(wood, -0.15));
  s += rc(0, 552, W, 12, wood2);
  // police s lahvemi
  s += rc(330, 190, 820, 14, wood2, 3) + rc(330, 330, 820, 14, wood2, 3);
  const bottles = ["#2f6a3a", "#8a4b1c", "#d9b86a", "#7a2230", "#2e5f8a"];
  for (let i = 0; i < 17; i++) {
    const x = 356 + i * 46;
    const col = bottles[i % bottles.length]!;
    s += `<path d="M${x} 190 v-70 q0 -10 8 -10 h6 q8 0 8 10 v70z" fill="${col}" stroke="${INKB}" stroke-width="3"/><rect x="${x + 2}" y="150" width="16" height="22" fill="#f3e9c8" opacity="0.8"/>`;
    s += `<path d="M${x} 330 v-60 q0 -10 8 -10 h6 q8 0 8 10 v60z" fill="${bottles[(i + 2) % bottles.length]}" stroke="${INKB}" stroke-width="3"/>`;
  }
  // rámované fotky a vlajka
  const frame = (x: number, y: number, fw: number, fh: number, col: string) => rc(x, y, fw, fh, "#d9c9a0", 4, `stroke="#3b2a18" stroke-width="8"`) + rc(x + 14, y + 14, fw - 28, fh - 28, col, 2);
  s += frame(1260, 160, 190, 140, "#4f6d85") + frame(1480, 200, 150, 190, "#7a5a3c") + frame(160, 190, 190, 140, "#5c7a56");
  s += `<path d="M1700 150 L1860 150 L1860 330 L1780 290 L1700 330Z" fill="#1d3557" stroke="${INKB}" stroke-width="6"/><circle cx="1780" cy="220" r="34" fill="#e63946"/>`;
  // neonový nápis
  s += c.glow(670, 450, 460, 150, "#4aa8ff", 0.5);
  s += `<rect x="430" y="400" width="480" height="104" rx="52" fill="#0a1830" stroke="#4aa8ff" stroke-width="7"/><text x="670" y="474" font-size="50" font-weight="bold" fill="#bfe3ff" text-anchor="middle" letter-spacing="3">MODRÁ ČÁRA</text>`;
  // pult
  s += rc(980, 600, 940, 120, "#7a4a22", 6, `stroke="${INKB}" stroke-width="6"`);
  s += rc(960, 576, 960, 34, "#c08552", 8, `stroke="${INKB}" stroke-width="5"`);
  s += rc(1000, 640, 880, 10, "#00000030", 0);
  // pípy
  for (const x of [1300, 1380, 1460]) s += `<rect x="${x - 10}" y="500" width="20" height="76" rx="6" fill="#c9ced6" stroke="${INKB}" stroke-width="4"/><rect x="${x - 26}" y="476" width="52" height="30" rx="8" fill="#b02a37" stroke="${INKB}" stroke-width="4"/>`;
  // půllitry
  const mug = (x: number) => `<rect x="${x}" y="522" width="46" height="56" rx="6" fill="#f2b632" stroke="${INKB}" stroke-width="4"/><rect x="${x}" y="522" width="46" height="16" rx="6" fill="#fff" opacity="0.9"/><path d="M${x + 46} 536 q26 0 26 22 q0 18 -26 16" fill="none" stroke="${INKB}" stroke-width="6"/>`;
  s += mug(1560) + mug(1650) + mug(1740);
  // podlaha
  s += rc(0, 720, W, H - 720, c.linear([[0, "#5b3a1e"], [1, "#2d1c0e"]]));
  for (let y = 744; y < H; y += 56) s += ln(0, y, W, y, "#1f130a", 4, 0.7);
  for (let x = 0; x < W; x += 210) s += ln(x, 720, x + ((x - 960) * 0.3), H, "#1f130a", 3, 0.5);
  // stůl s károvaným ubrusem vlevo
  s += `<path d="M160 800 L760 800 L820 850 L100 850Z" fill="#b02a37" stroke="${INKB}" stroke-width="6"/>`;
  for (let i = 0; i < 9; i++) s += ln(180 + i * 64, 800, 130 + i * 70, 850, "#fff", 8, 0.55);
  s += rc(150, 850, 20, 150, "#3b2a18", 3) + rc(740, 850, 20, 150, "#3b2a18", 3);
  // lampy
  for (const lx of [420, 1180, 1600]) {
    s += c.cone(lx, 70, 60, 380, 560, "#ffd58a", 0.16);
    s += `<path d="M${lx} 0 V70" stroke="#222" stroke-width="5"/><path d="M${lx - 56} 126 Q${lx} 40 ${lx + 56} 126Z" fill="#2f6a3a" stroke="${INKB}" stroke-width="5"/>`;
    s += c.glow(lx, 136, 190, 100, "#ffd58a", 0.7);
  }
  return s;
}

// ── Kontejner klubu (kancelář) ──────────────────────────────────────────────

function container(c: Ctx, pal: string[]): string {
  const [wall = "#495057", wall2 = "#adb5bd"] = pal;
  let s = rc(0, 0, W, H, c.linear([[0, shade(wall, -0.1)], [1, wall]]));
  // vlnitý plech
  for (let x = 0; x < W; x += 60) s += rc(x, 0, 30, 700, "#ffffff10", 0) + ln(x, 0, x, 700, shade(wall, -0.4), 3, 0.5);
  s += rc(0, 650, W, 60, shade(wall, -0.3));
  s += rc(0, 700, W, H - 700, c.linear([[0, "#7d7f83"], [1, "#55575b"]]));
  for (let x = -100; x < W + 100; x += 190) s += ln(x, 700, x * 1.12 - 100, H, "#4a4c50", 3, 0.5);
  // okno s žaluziemi
  s += rc(1100, 150, 520, 360, "#a8d4ee", 10, `stroke="#2b2f33" stroke-width="14"`);
  s += `<path d="M1100 420 L1620 220 M1180 500 L1620 330" stroke="#fff" stroke-width="60" opacity="0.14"/>`;
  s += `<path d="M1120 400 Q1220 340 1320 400 T1520 400 V500 H1120Z" fill="#7fb069" opacity="0.8"/>`;
  s += `<path d="M1150 300 L1310 300" stroke="#fff" stroke-width="30" stroke-linecap="round" opacity="0.7"/><path d="M1400 240 L1540 240" stroke="#fff" stroke-width="24" stroke-linecap="round" opacity="0.7"/>`;
  for (let y = 164; y < 500; y += 26) s += rc(1106, y, 508, 16, "#e9e3c8", 4, `opacity="0.92" stroke="#b6ae92" stroke-width="2"`);
  s += rc(1100, 150, 520, 12, "#2b2f33");
  // plakát a nástěnka
  s += rc(250, 200, 300, 220, "#e9d8a6", 6, `stroke="#3b2a18" stroke-width="8"`);
  const note = (x: number, y: number, col: string) => rc(x, y, 80, 70, col, 3, `stroke="#00000030" stroke-width="2"`);
  s += note(276, 224, "#fff3a3") + note(374, 232, "#ffd1d1") + note(466, 222, "#cfeaff") + note(284, 318, "#d8f3dc") + note(386, 322, "#fff3a3");
  s += `<path d="M300 224 L560 400" stroke="#d63a3a" stroke-width="3" opacity="0"/>`;
  // hodiny
  s += `<circle cx="760" cy="230" r="64" fill="#f4f1e6" stroke="${INKB}" stroke-width="8"/><path d="M760 230 V190 M760 230 L792 246" stroke="${INKB}" stroke-width="8" stroke-linecap="round"/><circle cx="760" cy="230" r="6" fill="${INKB}"/>`;
  // kartotéka
  s += rc(60, 360, 180, 360, "#8a9098", 6, `stroke="${INKB}" stroke-width="6"`);
  for (let i = 0; i < 3; i++) s += rc(76, 380 + i * 108, 148, 92, "#a0a6ad", 4, `stroke="${INKB}" stroke-width="4"`) + rc(124, 420 + i * 108, 52, 14, "#4a4f55", 4);
  // stůl, monitor, papíry
  s += rc(620, 700, 760, 40, "#8d6e4c", 6, `stroke="${INKB}" stroke-width="6"`);
  s += rc(640, 740, 26, 220, "#4a4f55", 3) + rc(1334, 740, 26, 220, "#4a4f55", 3);
  s += rc(880, 560, 230, 140, "#20242b", 10, `stroke="${INKB}" stroke-width="6"`) + rc(892, 572, 206, 110, "#3f8fd2", 4);
  s += `<path d="M910 600 h120 M910 624 h160 M910 648 h90" stroke="#d5ecff" stroke-width="8" stroke-linecap="round" opacity="0.8"/>` + rc(970, 700, 30, 28, "#4a4f55", 2);
  s += rc(700, 664, 130, 36, "#f4f1e6", 3, `stroke="#8a8670" stroke-width="3"`) + rc(710, 650, 130, 36, "#e9e3c8", 3, `stroke="#8a8670" stroke-width="3"`);
  s += `<path d="M1210 700 v-70 h70 v70z" fill="#d63a3a" stroke="${INKB}" stroke-width="5"/><path d="M1280 650 q36 0 36 26 q0 22 -36 22" fill="none" stroke="${INKB}" stroke-width="6"/>`;
  // rostlina
  s += `<path d="M1750 700 L1770 840 L1850 840 L1870 700Z" fill="#b5651d" stroke="${INKB}" stroke-width="5"/>`;
  for (const [dx, dy, rot] of [[-30, -90, -30], [0, -130, 0], [30, -90, 30]] as const) s += `<ellipse cx="${1810 + dx}" cy="${700 + dy}" rx="26" ry="80" fill="#3a8a4a" stroke="${INKB}" stroke-width="4" transform="rotate(${rot} 1810 700)"/>`;
  // zářivka
  s += rc(780, 0, 360, 20, "#d0d3d6") + rc(800, 20, 320, 12, "#fffdf0", 6);
  s += c.cone(960, 32, 320, 760, 640, "#fff8e0", 0.16) + c.glow(960, 40, 400, 120, "#fff8e0", 0.45);
  s += rc(0, 0, W, H, c.radial([[0.5, "#000", 0], [1, "#000", 0.25]], 0.5, 0.5, 0.8));
  return s;
}

// ── Stadion Zlatý puk (rivalova hala) ───────────────────────────────────────

function goldArena(c: Ctx, pal: string[]): string {
  const [dark = "#1a1a1a", gold = "#d4af37"] = pal;
  let s = rc(0, 0, W, H, c.linear([[0, "#08080a"], [0.6, dark], [1, "#26221a"]]));
  // světelné paprsky
  for (const [x, tilt] of [[260, 120], [700, 60], [1220, -60], [1660, -120]] as const) s += `<path d="M${x} 0 L${x + tilt - 150} 760 L${x + tilt + 150} 760Z" fill="${c.linear([[0, "#fff1b8", 0.3], [1, "#fff1b8", 0]])}"/>`;
  // oblouky tribun s diváky
  const rnd = seeded("gold");
  for (let k = 0; k < 6; k++) {
    const y = 230 + k * 62;
    s += `<path d="M0 ${y + 40} Q960 ${y - 60} ${W} ${y + 40} L${W} ${y + 100} Q960 ${y} 0 ${y + 100}Z" fill="${k % 2 ? "#1f1c14" : "#2b261a"}"/>`;
    for (let i = 0; i < 46; i++) {
      const x = 20 + i * 42 + rnd() * 8;
      const arc = y + 60 - 0.000115 * (x - 960) ** 2 * -1 * -1;
      const yy = y + 52 - 100 * (1 - ((x - 960) / 960) ** 2) * 0.55 + 20;
      s += `<circle cx="${r2(x)}" cy="${r2(yy)}" r="${r2(8 + rnd() * 4)}" fill="${["#e2c46a", "#caa94a", "#a98a34", "#f1dc9a", "#7d6a2a"][Math.floor(rnd() * 5)]}" opacity="${r2(0.25 + rnd() * 0.35)}"/>`;
      void arc;
    }
  }
  // zlatý puk na zadní stěně
  s += c.glow(960, 330, 420, 260, gold, 0.5);
  s += `<ellipse cx="960" cy="356" rx="220" ry="92" fill="#8f7415" stroke="${INKB}" stroke-width="8"/><ellipse cx="960" cy="330" rx="220" ry="92" fill="${gold}" stroke="${INKB}" stroke-width="8"/><ellipse cx="960" cy="326" rx="176" ry="68" fill="${shade(gold, 0.25)}" opacity="0.7"/>`;
  s += `<text x="960" y="344" font-size="58" font-weight="bold" fill="#14111f" text-anchor="middle" letter-spacing="4">ZLATÝ PUK</text>`;
  // vlajky
  for (const x of [250, 1670]) s += `<path d="M${x - 70} 150 H${x + 70} V420 L${x} 372 L${x - 70} 420Z" fill="#101012" stroke="${gold}" stroke-width="8"/><circle cx="${x}" cy="260" r="36" fill="${gold}"/>`;
  // LED mantinely
  s += rc(0, 600, W, 90, "#0d0d10") + rc(0, 596, W, 8, gold);
  for (let i = 0; i < 12; i++) s += `<text x="${80 + i * 160}" y="660" font-size="40" font-weight="bold" fill="${i % 2 ? gold : "#fff"}" text-anchor="middle" opacity="0.85">KRÁL</text>`;
  // led se zrcadlením
  s += rc(0, 690, W, H - 690, c.linear([[0, "#d9dde0"], [1, "#9ca3a8"]]));
  s += rc(0, 690, W, H - 690, c.radial([[0, gold, 0.35], [1, gold, 0]], 0.5, 0.35, 0.7));
  s += `<path d="M0 760 H${W}" stroke="${gold}" stroke-width="10" opacity="0.7"/>`;
  s += c.glow(960, 840, 1000, 140, "#fff7d1", 0.5);
  // červený koberec
  s += `<path d="M740 690 L1180 690 L1480 1080 L440 1080Z" fill="#7a1622" opacity="0.88"/><path d="M740 690 L760 690 L470 1080 L440 1080Z M1180 690 L1160 690 L1450 1080 L1480 1080Z" fill="${gold}" opacity="0.8"/>`;
  s += rc(0, 0, W, H, c.radial([[0.55, "#000", 0], [1, "#000", 0.5]], 0.5, 0.5, 0.8));
  return s;
}

// ── Obecné pozadí z palety (nové lokace) ────────────────────────────────────

function generic(c: Ctx, id: string, pal: string[]): string {
  const [c0 = "#1d3557", c1 = "#457b9d", c2 = "#f1faee"] = pal.filter(isHex);
  const r = seeded(id);
  let s = rc(0, 0, W, H, c.linear([[0, shade(c0, -0.15)], [1, mix(c0, c1, 0.7)]]));
  // okna a siluety
  const n = 4 + Math.floor(r() * 3);
  for (let i = 0; i < n; i++) {
    const bw = 160 + r() * 200;
    const bh = 160 + r() * 240;
    const x = 80 + (i * (W - 200)) / n + r() * 40;
    const y = 150 + r() * 140;
    s += rc(x, y, bw, bh, mix(c2, c1, 0.6), 10, `opacity="${r2(0.16 + r() * 0.16)}" stroke="${INKB}" stroke-width="4"`);
  }
  s += rc(0, 700, W, H - 700, c.linear([[0, shade(c1, -0.35)], [1, shade(c1, -0.6)]]));
  s += `<path d="M0 700 H${W}" stroke="${c2}" stroke-width="6" opacity="0.4"/>`;
  for (let x = -200; x < W + 200; x += 160) s += ln(x, 700, x * 1.2 - 190, H, "#00000040", 3, 0.6);
  s += c.cone(960, 0, 140, 900, 760, c2, 0.16) + c.glow(960, 30, 400, 120, c2, 0.4);
  return s;
}

// ── Úvod a výzva k hlasování ────────────────────────────────────────────────

/** Pozadí úvodu a výzvy k hlasování: tmavý led, rozostřená světla, kruh buly. Vkládá se do jiné SVG vrstvy. */
export function titleBackdrop(w: number, h: number): string {
  const c = new Ctx();
  const r = seeded("title");
  let s = rc(0, 0, W, H, c.linear([[0, "#070d1d"], [0.55, "#12264a"], [1, "#4a1626"]], 0, 0, 1, 1));
  for (const [x, col] of [[320, "#4aa8ff"], [960, "#fff1b8"], [1600, "#ff5d73"]] as const) s += c.cone(x, 0, 60, 640, 1000, col, 0.18) + c.glow(x, 30, 260, 120, col, 0.55);
  for (let i = 0; i < 26; i++) s += `<circle cx="${r2(r() * W)}" cy="${r2(r() * H)}" r="${r2(10 + r() * 50)}" fill="#fff" opacity="${r2(0.025 + r() * 0.05)}"/>`;
  // led s kruhem buly
  s += rc(0, 700, W, H - 700, c.linear([[0, "#bcd2e6", 0.18], [1, "#8fb0cc", 0.05]]));
  s += `<ellipse cx="960" cy="880" rx="640" ry="150" fill="none" stroke="#e63946" stroke-width="8" opacity="0.55"/><path d="M0 700 H${W}" stroke="#9fc4e6" stroke-width="4" opacity="0.4"/><path d="M960 700 V${H}" stroke="#e63946" stroke-width="8" opacity="0.28"/>`;
  s += c.glow(960, 880, 760, 120, "#ffffff", 0.18);
  // „cover“ ručně (vnořené <svg> se slice u svislého formátu shazuje resvg): měřítko, vystředění a ořez.
  const k = Math.max(w / W, h / H);
  const clip = c.id("clip");
  return `<defs>${c.defs}<clipPath id="${clip}"><rect width="${w}" height="${h}"/></clipPath></defs><g clip-path="url(#${clip})"><g transform="translate(${r2((w - W * k) / 2)} ${r2((h - H * k) / 2)}) scale(${r2(k * 1000) / 1000})">${flattenOpacity(s)}</g></g>`;
}

// ── vstupní bod ─────────────────────────────────────────────────────────────

const DESIGNS: Record<string, (c: Ctx, pal: string[]) => string> = {
  "zimni-stadion": stadium,
  satna: lockerRoom,
  "hospoda-modra-cara": pub,
  "kontejner-klubu": container,
  "stadion-zlaty-puk": goldArena,
};

export const DESIGNED_LOCATIONS = Object.keys(DESIGNS);

/** Vestavěné pozadí lokace 16:9. Paleta z dat lokace přebarví ručně navržené scény i obecné pozadí. */
export function backgroundArt(location: Pick<Location, "id" | "visual"> | null, id: string, w = 1920, h = 1080): string {
  const c = new Ctx();
  const pal = (location?.visual.palette ?? []).filter(isHex);
  const design = DESIGNS[id];
  const body = design ? design(c, pal) : generic(c, id, pal);
  return wrap(c, body, w, h);
}
