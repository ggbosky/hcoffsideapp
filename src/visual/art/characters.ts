import type { Character, Expression } from "../../domain";
import { circle, ellipse, faceFeatures, flattenOpacity, withClosedMouth, INK, isHex, limb, mix, moodFx, path, poseFor, r2, rect, seeded, shade, shape, type Pose } from "./kit";

/*
 * Vestavěné postavy: plochý kreslený styl, celá postava 600×900 na průhledném pozadí, osm výrazů.
 * Hlava je kolem (300, 230), nohy končí kolem y = 865 – stejná geometrie jako dřívější zástupný obrázek,
 * takže rozvržení záběrů (kamera, „bust“ výřez) funguje beze změny.
 */

export const SPRITE_W = 600;
export const SPRITE_H = 900;

type Art = (expression: Expression, pal: [string, string]) => string;

/** Společné díly těla. */
const SKIN = { light: "#f3cfae", mid: "#e8b88f", tan: "#e3ad82", warm: "#d99b6c" };

function sprite(body: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SPRITE_W}" height="${SPRITE_H}" viewBox="0 0 ${SPRITE_W} ${SPRITE_H}" font-family="DejaVu Sans">${flattenOpacity(body)}</svg>`;
}

const groundShadow = (rx = 175) => `<ellipse cx="300" cy="868" rx="${rx}" ry="17" fill="#000" opacity="0.2"/>`;

interface LegsOpts {
  pants: string;
  shoe?: string;
  sole?: string;
  width?: number;
  gap?: number;
  top?: number;
  bottom?: number;
  sock?: string;
}

function legs(o: LegsOpts): string {
  const w = o.width ?? 82;
  const gap = o.gap ?? 20;
  const top = o.top ?? 620;
  const bottom = o.bottom ?? 836;
  const shoe = o.shoe ?? "#f4f4f4";
  const xl = 300 - gap / 2 - w;
  const xr = 300 + gap / 2;
  const sockTop = bottom - 70;
  let out = "";
  for (const x of [xl, xr]) {
    out += shape(rect(x, top, w, bottom - top, 28), o.pants);
    if (o.sock) out += shape(rect(x + 3, sockTop, w - 6, bottom - sockTop, 14), o.sock, { sw: 5 });
    // bota / brusle
    const dir = x < 300 ? -1 : 1;
    const fx = x + w / 2 + dir * 8;
    out += shape(ellipse(fx, bottom + 8, w * 0.72, 26), shoe);
    out += `<path d="M${r2(fx - w * 0.6)} ${bottom + 20} L${r2(fx + w * 0.6)} ${bottom + 20}" stroke="${o.sole ?? "#2c2c3a"}" stroke-width="8" stroke-linecap="round"/>`;
  }
  return out;
}

function torso(color: string, width: number, opts: { top?: number; height?: number; rx?: number } = {}): string {
  const top = opts.top ?? 392;
  const height = opts.height ?? 300;
  return shape(rect(300 - width / 2, top, width, height, opts.rx ?? 78), color);
}

function neck(skin: string, y = 330): string {
  return shape(rect(262, y, 76, 90, 30), shade(skin, -0.1));
}

function hand(x: number, y: number, skin: string, r = 33): string {
  return shape(circle(x, y, r), skin);
}

/** Paže (rukáv + dlaň). `cuff` = barva manžety, `stripe` = podélný pruh na rukávu. */
function arms(pose: Pose, sleeve: string, skin: string, o: { width?: number; cuff?: string; stripe?: string; handR?: number; showHandL?: boolean; showHandR?: boolean } = {}): string {
  const w = o.width ?? 66;
  let out = "";
  for (const side of ["left", "right"] as const) {
    const d = side === "left" ? pose.left : pose.right;
    out += limb(d, sleeve, w);
    if (o.stripe) out += `<path d="${d}" fill="none" stroke="${o.stripe}" stroke-width="12" stroke-linecap="butt" opacity="0.95"/>`;
    const [hx, hy] = side === "left" ? pose.handL : pose.handR;
    if (o.cuff) out += `<circle cx="${hx}" cy="${hy}" r="${(o.handR ?? 33) + 4}" fill="${o.cuff}" stroke="${INK}" stroke-width="5"/>`;
    const show = side === "left" ? o.showHandL !== false : o.showHandR !== false;
    if (show) out += hand(hx, hy, skin, (o.handR ?? 33) - (o.cuff ? 4 : 0));
  }
  return out;
}

interface HeadOpts {
  skin: string;
  rx?: number;
  ry?: number;
  cy?: number;
  cheeks?: string;
  noseColor?: string;
  noseSize?: number;
  ears?: boolean;
}

/** Hlava (obrys, uši, nos, tváře); oči a ústa se kreslí zvlášť. */
function head(o: HeadOpts, e: Expression): string {
  const rx = o.rx ?? 128;
  const ry = o.ry ?? 120;
  const cy = o.cy ?? 232;
  const skin = o.skin;
  let out = "";
  if (o.ears !== false) {
    out += shape(ellipse(300 - rx + 2, cy + 14, 22, 32), shade(skin, -0.04));
    out += shape(ellipse(300 + rx - 2, cy + 14, 22, 32), shade(skin, -0.04));
    out += `<path d="M${300 - rx + 2} ${cy + 4} q-6 12 2 24 M${300 + rx - 2} ${cy + 4} q6 12 -2 24" stroke="${shade(skin, -0.25)}" stroke-width="4" fill="none" stroke-linecap="round"/>`;
  }
  out += shape(ellipse(300, cy, rx, ry), skin);
  // měkký stín pod čelem a tváře
  out += `<ellipse cx="300" cy="${cy + ry - 22}" rx="${rx - 26}" ry="22" fill="${shade(skin, -0.18)}" opacity="0.28"/>`;
  const blush = o.cheeks ?? (e === "happy" || e === "worried" || e === "surprised" ? "#ff8a8a" : "#f08a8a");
  out += `<ellipse cx="${300 - rx * 0.62}" cy="${cy + 52}" rx="22" ry="13" fill="${blush}" opacity="${e === "happy" ? 0.55 : 0.28}"/><ellipse cx="${300 + rx * 0.62}" cy="${cy + 52}" rx="22" ry="13" fill="${blush}" opacity="${e === "happy" ? 0.55 : 0.28}"/>`;
  const ns = o.noseSize ?? 1;
  out += shape(ellipse(300, cy + 34, 18 * ns, 14 * ns), o.noseColor ?? shade(skin, -0.1), { sw: 4 });
  return out;
}

// ═══ Trenér Bohouš ═══════════════════════════════════════════════════════════

const bohous: Art = (e, [main, accent]) => {
  const skin = SKIN.mid;
  const pose = poseFor(e);
  const jacket = main;
  const pants = shade(main, -0.35);
  const lanyard = `<path d="M262 395 L300 470 L338 395" fill="none" stroke="${accent}" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>`;
  const whistle = shape(ellipse(300, 484, 20, 15), "#cfd5df", { sw: 4 }) + shape(rect(300, 476, 30, 14, 6), "#cfd5df", { sw: 4 }) + circle(296, 484, 4).replace("/>", ` fill="${INK}"/>`);
  const zip = `<path d="M300 408 L300 690" stroke="${shade(jacket, -0.4)}" stroke-width="6"/>`;
  const collar = shape(path("M236 396 Q300 440 364 396 L346 372 Q300 408 254 372Z"), shade(jacket, 0.12)) + `<path d="M246 380 Q300 418 354 380" fill="none" stroke="${accent}" stroke-width="7" stroke-linecap="round"/>`;
  const logo = shape(circle(352, 480, 24), "#fff", { sw: 4 }) + `<circle cx="352" cy="480" r="14" fill="${accent}"/><ellipse cx="352" cy="480" rx="9" ry="5" fill="#111"/>`;
  const thermos = (x: number, y: number) =>
    shape(rect(x - 20, y - 56, 40, 110, 12), "#9db4c0", { sw: 5 }) + shape(rect(x - 22, y - 74, 44, 26, 8), accent, { sw: 5 }) + `<rect x="${x - 12}" y="${y - 40}" width="8" height="80" rx="4" fill="#fff" opacity="0.5"/>`;
  const holdRight = e === "neutral" || e === "worried" || e === "sad" || e === "tired" || e === "angry";
  const hair =
    shape(ellipse(186, 190, 24, 40), "#c9ced6", { sw: 4 }) +
    shape(ellipse(414, 190, 24, 40), "#c9ced6", { sw: 4 }) +
    shape(path("M214 128 Q300 76 386 128 Q350 108 300 106 Q250 108 214 128Z"), "#c9ced6", { sw: 4 });
  const stache = shape(path("M252 296 Q262 276 300 288 Q338 276 348 296 Q336 318 300 304 Q264 318 252 296Z"), "#d7dbe2", { sw: 5 });
  return (
    groundShadow() +
    legs({ pants, shoe: "#f4f4f4", sole: accent }) +
    torso(jacket, 300) +
    zip +
    logo +
    neck(skin) +
    collar +
    lanyard +
    whistle +
    arms(pose, jacket, skin, { stripe: accent, cuff: shade(jacket, -0.25) }) +
    (holdRight ? thermos(pose.handR[0], pose.handR[1] + 10) + hand(pose.handR[0], pose.handR[1] + 6, skin, 33) : "") +
    head({ skin, noseColor: "#e38f7a", noseSize: 1.15 }, e) +
    hair +
    faceFeatures(e, { browColor: "#8a93a3", browWidth: 14, mouthY: 312 }) +
    stache +
    `<path d="M214 214 q-10 6 0 12 M386 214 q10 6 0 12" stroke="${shade(skin, -0.28)}" stroke-width="4" fill="none" stroke-linecap="round"/>` +
    moodFx(e)
  );
};

// ═══ Brankář Ivan („Zeď“) ═══════════════════════════════════════════════════

const ivan: Art = (e, [main, dark]) => {
  const skin = SKIN.tan;
  const pose = poseFor(e, 452, 158);
  const pad = "#f1f5ee";
  const pads = [-1, 1]
    .map((s) => {
      const x = 300 + s * 52 - 52;
      return shape(rect(x - 14, 612, 118, 240, 40), pad) + `<rect x="${x + 4}" y="676" width="82" height="14" rx="7" fill="${main}"/><rect x="${x + 4}" y="722" width="82" height="14" rx="7" fill="${main}"/><rect x="${x + 4}" y="768" width="82" height="14" rx="7" fill="${main}"/>`;
    })
    .join("");
  const beard = shape(path("M178 244 Q176 360 300 372 Q424 360 422 244 Q410 300 300 304 Q190 300 178 244Z"), "#4a2f20", { sw: 5 });
  // maska s malovanými cihlami, vyhrnutá na čele
  const bricks = (() => {
    let s = "";
    for (let row = 0; row < 4; row++) {
      const y = 58 + row * 26;
      const off = row % 2 ? 0 : 22;
      for (let x = 172 + off - 44; x < 430; x += 44) s += `<rect x="${x}" y="${y}" width="40" height="22" rx="3" fill="#c0563a" stroke="#fff" stroke-width="3"/>`;
    }
    return s;
  })();
  const mask = `<clipPath id="mk"><path d="M170 190 Q172 52 300 46 Q428 52 430 190 Q400 130 300 124 Q200 130 170 190Z"/></clipPath><g clip-path="url(#mk)"><rect x="160" y="40" width="280" height="160" fill="#fff"/>${bricks}</g><path d="M170 190 Q172 52 300 46 Q428 52 430 190 Q400 130 300 124 Q200 130 170 190Z" fill="none" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>`;
  const blocker = (x: number, y: number) => shape(rect(x - 36, y - 56, 72, 100, 14), "#fff", { sw: 5 }) + `<rect x="${x - 26}" y="${y - 44}" width="52" height="22" rx="6" fill="${main}"/>`;
  const catcher = (x: number, y: number) => shape(ellipse(x, y - 6, 52, 58), "#fff", { sw: 5 }) + `<path d="M${x - 30} ${y - 6} Q${x} ${y + 24} ${x + 30} ${y - 6}" stroke="${main}" stroke-width="10" fill="none" stroke-linecap="round"/>`;
  return (
    groundShadow(200) +
    legs({ pants: dark, shoe: "#2c2c3a", gap: 16, width: 78, sock: main }) +
    pads +
    torso(main, 350, { top: 384, height: 290, rx: 90 }) +
    `<path d="M170 430 Q300 470 430 430" fill="none" stroke="${dark}" stroke-width="14" stroke-linecap="round"/><path d="M300 440 L300 676" stroke="${dark}" stroke-width="8"/><text x="300" y="590" font-size="78" font-weight="bold" fill="#fff" text-anchor="middle" opacity="0.9" stroke="${INK}" stroke-width="3">1</text>` +
    neck(skin, 318) +
    arms(pose, main, skin, { width: 76, cuff: dark, showHandL: false, showHandR: false, handR: 36 }) +
    catcher(pose.handL[0], pose.handL[1] + 10) +
    blocker(pose.handR[0], pose.handR[1] + 8) +
    head({ skin, rx: 134, ry: 124, noseSize: 1.2 }, e) +
    beard +
    `<path d="M178 190 Q182 96 300 92 Q418 96 422 190 Q420 130 300 118 Q182 130 178 190Z" fill="#4a2f20" stroke="${INK}" stroke-width="5" stroke-linejoin="round"/>` +
    mask +
    faceFeatures(e, { browColor: "#4a2f20", browWidth: 15, mouthY: 322, lipColor: "#7a2c2c", eyeGap: 54 }) +
    moodFx(e, 300, 60)
  );
};

// ═══ Kapitánka Dáša ═════════════════════════════════════════════════════════

const dasa: Art = (e, [main, navy]) => {
  const skin = SKIN.light;
  const pose = poseFor(e, 446, 128);
  const hairC = "#7b4a2e";
  const hairD = shade(hairC, -0.25);
  const ponyShake = e === "angry" || e === "surprised" ? 14 : e === "happy" || e === "talking" ? 8 : e === "sad" || e === "tired" ? -6 : 0;
  const pony = `<g transform="rotate(${ponyShake} 420 150)">${shape(path("M410 112 Q520 96 520 210 Q518 320 470 380 Q484 280 450 214 Q430 170 396 170Z"), hairC, { sw: 5 })}<path d="M470 380 Q506 300 502 214" fill="none" stroke="${hairD}" stroke-width="6" stroke-linecap="round"/>${shape(rect(396, 126, 30, 52, 12), main, { sw: 4 })}</g>`;
  const hairFront =
    shape(path("M174 236 Q150 96 300 80 Q450 96 426 236 Q420 168 360 144 Q320 188 232 170 Q190 190 174 236Z"), hairC, { sw: 5 }) +
    `<path d="M232 170 Q260 150 300 142" fill="none" stroke="${hairD}" stroke-width="5" stroke-linecap="round"/>`;
  const jersey = main;
  const stripes = `<rect x="176" y="560" width="248" height="22" fill="${navy}"/><rect x="176" y="602" width="248" height="22" fill="${navy}"/>`;
  const cBadge = shape(circle(356, 470, 31), "#fff", { sw: 4 }) + `<text x="356" y="484" font-size="42" font-weight="bold" fill="${navy}" text-anchor="middle">C</text>`;
  const watch = (x: number, y: number) => shape(rect(x - 28, y + 22, 56, 22, 6), "#2f3550", { sw: 4 }) + shape(rect(x - 14, y + 19, 28, 28, 7), "#8fd3ff", { sw: 4 });
  const watchHand = e === "talking" || e === "happy" ? pose.handL : pose.handL;
  return (
    groundShadow(150) +
    pony +
    legs({ pants: navy, shoe: "#f4f4f4", sock: main, width: 74, gap: 18 }) +
    torso(jersey, 262, { rx: 74 }) +
    `<path d="M176 440 L176 620 M424 440 L424 620" stroke="${navy}" stroke-width="10" opacity="0.5"/>` +
    stripes +
    cBadge +
    neck(skin) +
    `<path d="M248 392 Q300 438 352 392" fill="none" stroke="${navy}" stroke-width="12" stroke-linecap="round"/>` +
    arms(pose, jersey, skin, { width: 60, cuff: navy, handR: 31 }) +
    watch(watchHand[0], watchHand[1] - 30) +
    head({ skin, rx: 122, ry: 118, cheeks: "#ff9a9a", noseSize: 0.8 }, e) +
    hairFront +
    faceFeatures(e, { eyelash: true, browColor: hairD, browWidth: 10, mouthY: 304, lipColor: "#c0475a", mouthW: 34 }) +
    moodFx(e)
  );
};

// ═══ Pokladník Mirek ════════════════════════════════════════════════════════

const mirek: Art = (e, [grey, light]) => {
  const skin = "#f1d2b6";
  const pose = poseFor(e, 458, 112);
  const vest = grey;
  const shirt = light;
  const calc = (x: number, y: number) => {
    let keys = "";
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) keys += `<rect x="${x - 21 + c * 15}" y="${y - 14 + r * 15}" width="11" height="11" rx="3" fill="#cfd8ec"/>`;
    return shape(rect(x - 28, y - 52, 56, 98, 8), "#2b2f3d", { sw: 5 }) + `<rect x="${x - 21}" y="${y - 44}" width="42" height="22" rx="3" fill="#a8e6a3"/>` + keys;
  };
  const binder = (x: number, y: number) => shape(rect(x - 44, y - 62, 88, 118, 8), "#3a6ea5", { sw: 5 }) + `<rect x="${x - 30}" y="${y - 30}" width="60" height="38" rx="3" fill="#fff"/><path d="M${x - 22} ${y - 18} h44 M${x - 22} ${y - 8} h36 M${x - 22} ${y + 2} h40" stroke="#9aa3b5" stroke-width="3"/>`;
  const chain = `<path d="M178 244 Q150 320 230 420 M422 244 Q450 320 370 420" fill="none" stroke="#c9b037" stroke-width="3" stroke-dasharray="6 4"/>`;
  const glasses = `<circle cx="248" cy="228" r="34" fill="#cfe9ff" fill-opacity="0.35" stroke="#3a2f2f" stroke-width="7"/><circle cx="352" cy="228" r="34" fill="#cfe9ff" fill-opacity="0.35" stroke="#3a2f2f" stroke-width="7"/><path d="M282 224 Q300 214 318 224" fill="none" stroke="#3a2f2f" stroke-width="7"/><path d="M214 224 L178 214 M386 224 L422 214" stroke="#3a2f2f" stroke-width="6" stroke-linecap="round"/>`;
  const hair =
    shape(ellipse(184, 196, 22, 38), "#f3f3f3", { sw: 4 }) +
    shape(ellipse(416, 196, 22, 38), "#f3f3f3", { sw: 4 }) +
    `<path d="M214 112 Q250 90 300 92" fill="none" stroke="#fff" stroke-width="12" stroke-linecap="round" opacity="0.55"/>`;
  const wrinkles = `<path d="M196 262 q8 10 0 20 M404 262 q-8 10 0 20 M250 150 q50 -12 100 0" stroke="${shade(skin, -0.28)}" stroke-width="3.5" fill="none" stroke-linecap="round"/>`;
  return (
    groundShadow(130) +
    legs({ pants: "#4b4f5e", shoe: "#5a3d2b", sole: "#2c2c3a", width: 70, gap: 22, top: 650, bottom: 836 }) +
    torso(shirt, 230, { top: 396, height: 290, rx: 66 }) +
    shape(path("M196 410 L196 686 L404 686 L404 410 L346 410 L300 520 L254 410Z"), vest) +
    `<path d="M300 520 L300 684" stroke="${shade(vest, -0.35)}" stroke-width="5"/>` +
    [560, 610, 654].map((y) => `<circle cx="318" cy="${y}" r="7" fill="${shade(vest, -0.4)}"/>`).join("") +
    shape(path("M300 396 L284 430 L300 540 L316 430Z"), "#2f4a7a", { sw: 4 }) +
    neck(skin, 336) +
    chain +
    arms(pose, shade(vest, 0.05), skin, { width: 56, cuff: shirt, handR: 29, showHandL: true }) +
    binder(pose.handL[0], pose.handL[1] + 14) +
    calc(pose.handR[0], pose.handR[1] + 10) +
    head({ skin, rx: 118, ry: 116, noseSize: 1.1, noseColor: "#e9a791" }, e) +
    hair +
    wrinkles +
    faceFeatures(e, { browColor: "#c7c7c7", browWidth: 9, eyeGap: 50, mouthY: 306, mouthW: 30 }) +
    glasses +
    moodFx(e)
  );
};

// ═══ Správce Halúska ════════════════════════════════════════════════════════

const haluska: Art = (e, [brown, green]) => {
  const skin = SKIN.warm;
  const pose = poseFor(e, 450, 140);
  const shirt = green;
  const overalls = brown;
  const wrench = (x: number, y: number) =>
    `<g transform="rotate(-24 ${x} ${y})">${shape(rect(x - 9, y - 96, 18, 190, 8), "#aeb6c2", { sw: 5 })}${shape(path(`M${x - 28} ${y - 96} a28 28 0 1 1 56 0 l-14 0 l0 -18 l-28 0 l0 18z`), "#aeb6c2", { sw: 5 })}</g>`;
  const plaid = (() => {
    let s = "";
    for (let x = 170; x < 430; x += 36) s += `<path d="M${x} 400 V690" stroke="${shade(shirt, -0.28)}" stroke-width="5" opacity="0.5"/>`;
    for (let y = 420; y < 690; y += 36) s += `<path d="M170 ${y} H430" stroke="${shade(shirt, -0.28)}" stroke-width="5" opacity="0.5"/>`;
    return s;
  })();
  const ushanka =
    shape(path("M170 190 Q172 60 300 56 Q428 60 430 190 Q420 140 300 132 Q180 140 170 190Z"), "#6b5240", { sw: 5 }) +
    shape(path("M170 170 Q146 220 160 300 Q196 312 206 260 Q214 200 204 160Z"), "#5a4636", { sw: 5 }) +
    shape(path("M430 170 Q454 220 440 300 Q404 312 394 260 Q386 200 396 160Z"), "#5a4636", { sw: 5 }) +
    `<path d="M186 150 Q300 112 414 150" fill="none" stroke="#8a6f58" stroke-width="16" stroke-linecap="round"/>` +
    shape(circle(300, 96, 15), "#c0392b", { sw: 4 });
  const stubble = (() => {
    const r = seeded("halusha");
    let s = "";
    for (let i = 0; i < 46; i++) {
      const a = r() * Math.PI;
      const x = 300 + Math.cos(a) * 100 * (r() * 0.9 + 0.1);
      const y = 270 + Math.sin(a) * 78 * r();
      if (Math.abs(x - 300) < 34 && y < 318 && y > 292) continue;
      s += `<circle cx="${r2(x)}" cy="${r2(y)}" r="2.2" fill="#3a2b22" opacity="0.55"/>`;
    }
    return s;
  })();
  return (
    groundShadow(170) +
    legs({ pants: overalls, shoe: "#4a3828", sole: "#222", width: 86, gap: 14 }) +
    torso(shirt, 310) +
    plaid +
    shape(path("M196 520 L196 692 L404 692 L404 520Z"), overalls) +
    shape(path("M214 392 L240 392 L252 524 L204 524Z"), overalls, { sw: 5 }) +
    shape(path("M386 392 L360 392 L348 524 L396 524Z"), overalls, { sw: 5 }) +
    shape(rect(238, 560, 124, 66, 10), shade(overalls, -0.12), { sw: 4 }) +
    shape(circle(222, 530, 9), "#d9c27a", { sw: 3 }) +
    shape(circle(378, 530, 9), "#d9c27a", { sw: 3 }) +
    neck(skin) +
    arms(pose, shirt, skin, { width: 68, cuff: shade(shirt, -0.3) }) +
    wrench(pose.handR[0], pose.handR[1] + 6) +
    hand(pose.handR[0], pose.handR[1] + 8, skin, 33) +
    head({ skin, rx: 128, noseSize: 1.2, noseColor: "#d2826b" }, e) +
    stubble +
    ushanka +
    faceFeatures(e, { browColor: "#3a2b22", browWidth: 15, scowl: true, mouthY: 310, lipColor: "#6e2c2c" }) +
    moodFx(e, 300, 60)
  );
};

// ═══ Rival Král ═════════════════════════════════════════════════════════════

const kral: Art = (e, [gold, black]) => {
  const skin = "#e6b48a";
  const pose = poseFor(e, 448, 148);
  const coat = "#24242c";
  const coatLight = "#33333d";
  const hair =
    shape(path("M176 214 Q150 80 300 70 Q460 80 424 214 Q420 150 372 130 Q330 160 252 140 Q196 160 176 214Z"), "#e9e4d0", { sw: 5 }) +
    `<path d="M236 118 Q310 96 380 130 M214 150 Q300 118 396 156" fill="none" stroke="#c7c1a6" stroke-width="5" stroke-linecap="round"/>`;
  const shades =
    shape(path("M226 206 Q226 200 236 200 L284 200 Q298 200 296 216 Q292 252 262 252 Q230 250 226 216Z"), "#101014", { sw: 5 }) +
    shape(path("M374 206 Q374 200 364 200 L316 200 Q302 200 304 216 Q308 252 338 252 Q370 250 374 216Z"), "#101014", { sw: 5 }) +
    `<path d="M296 214 H304" stroke="${gold}" stroke-width="8"/><path d="M226 210 L186 204 M374 210 L414 204" stroke="${gold}" stroke-width="6" stroke-linecap="round"/><path d="M240 210 L262 232 M330 208 L348 226" stroke="#fff" stroke-width="5" opacity="0.35" stroke-linecap="round"/>`;
  const ring = (x: number, y: number) => `<circle cx="${x + 8}" cy="${y + 4}" r="10" fill="${gold}" stroke="${INK}" stroke-width="3"/><ellipse cx="${x + 8}" cy="${y - 6}" rx="9" ry="5" fill="#111" stroke="${gold}" stroke-width="3"/>`;
  const smirk = e === "neutral" ? `<path d="M262 306 Q300 312 338 296" fill="none" stroke="${INK}" stroke-width="8" stroke-linecap="round"/>` : null;
  const face = faceFeatures(e, { browColor: "#b9b39a", browWidth: 10, mouthY: 306, hideEyes: true });
  // oči u neutrální a ostatních výrazů skrývají brýle – ústa a obočí zůstávají
  return (
    groundShadow(170) +
    legs({ pants: black, shoe: "#0f0f12", sole: gold, width: 80 }) +
    torso("#f4f4f4", 250, { top: 392 }) +
    // dlouhý kabát
    shape(path("M168 408 Q168 392 190 392 L236 392 L290 470 L300 700 L172 760 Q150 600 168 408Z"), coat) +
    shape(path("M432 408 Q432 392 410 392 L364 392 L310 470 L300 700 L428 760 Q450 600 432 408Z"), coat) +
    shape(path("M236 392 L300 470 L264 424Z"), coatLight, { sw: 4 }) +
    shape(path("M364 392 L300 470 L336 424Z"), coatLight, { sw: 4 }) +
    `<path d="M236 392 L290 470 L284 560 M364 392 L310 470 L316 560" fill="none" stroke="${gold}" stroke-width="6" stroke-linecap="round"/>` +
    shape(path("M292 428 L308 428 L314 560 L300 580 L286 560Z"), gold, { sw: 4 }) +
    [598, 640].map((y) => `<circle cx="${y === 598 ? 288 : 288}" cy="${y}" r="7" fill="${gold}" stroke="${INK}" stroke-width="2"/>`).join("") +
    neck(skin, 326) +
    arms(pose, coat, skin, { width: 68, cuff: "#fff", handR: 31 }) +
    ring(pose.handR[0], pose.handR[1]) +
    head({ skin, rx: 124, ry: 118, noseSize: 1.0 }, e) +
    hair +
    face +
    (smirk ?? "") +
    shades +
    moodFx(e)
  );
};

// ═══ Maskot Offík (bobr) ════════════════════════════════════════════════════

const offik: Art = (e, [fur, jerseyColor]) => {
  const furD = shade(fur, -0.22);
  const belly = shade(fur, 0.35);
  const pose = poseFor(e, 470, 128);
  const paw = (x: number, y: number) => shape(circle(x, y, 32), fur);
  const stick =
    `<g transform="rotate(14 470 700)">${shape(rect(446, 470, 26, 330, 10), "#d9b27a", { sw: 5 })}${shape(path("M446 790 L472 790 L540 828 L540 848 L446 848Z"), "#d9b27a", { sw: 5 })}<path d="M450 520 H468 M450 580 H468 M450 640 H468" stroke="#8c6a3c" stroke-width="5"/></g>`;
  const tailSkin = shape(path("M410 690 Q500 700 520 790 Q440 800 396 740Z"), furD, { sw: 5 });
  const jersey =
    shape(path("M150 430 Q150 392 200 392 L400 392 Q450 392 450 430 L470 760 Q300 790 130 760Z"), jerseyColor) +
    `<path d="M140 700 Q300 730 460 700 M138 728 Q300 758 462 728" fill="none" stroke="#fff" stroke-width="12"/>` +
    `<text x="300" y="640" font-size="150" font-weight="bold" fill="#fff" text-anchor="middle" stroke="${INK}" stroke-width="5">0</text>`;
  const features = faceFeatures(e, { eyeGap: 56, cy: 214, mouthY: 296, mouthW: 30, browColor: furD, browWidth: 12 });
  const teeth = `<g stroke="${INK}" stroke-width="4" stroke-linejoin="round"><rect x="282" y="${e === "talking" || e === "surprised" ? 306 : 296}" width="18" height="34" rx="4" fill="#fffdf2"/><rect x="300" y="${e === "talking" || e === "surprised" ? 306 : 296}" width="18" height="34" rx="4" fill="#fffdf2"/></g>`;
  return (
    groundShadow(150) +
    tailSkin +
    stick +
    // nohy – chlupaté nožičky a velké pantofle
    shape(ellipse(240, 828, 62, 30), furD) +
    shape(ellipse(360, 828, 62, 30), furD) +
    jersey +
    arms(pose, jerseyColor, fur, { width: 70, cuff: "#fff", showHandL: false, showHandR: false }) +
    paw(pose.handL[0], pose.handL[1]) +
    paw(pose.handR[0], pose.handR[1]) +
    // hlava
    shape(circle(190, 124, 44), fur) +
    shape(circle(410, 124, 44), fur) +
    `<circle cx="190" cy="124" r="22" fill="#e9a99a"/><circle cx="410" cy="124" r="22" fill="#e9a99a"/>` +
    shape(ellipse(300, 226, 140, 128), fur) +
    `<ellipse cx="300" cy="136" rx="86" ry="40" fill="${shade(fur, 0.18)}" opacity="0.5"/>` +
    shape(ellipse(300, 286, 82, 62), belly, { sw: 5 }) +
    shape(ellipse(300, 258, 28, 20), "#3a2410", { sw: 4 }) +
    `<ellipse cx="292" cy="252" rx="8" ry="5" fill="#fff" opacity="0.5"/>` +
    features +
    teeth +
    `<path d="M230 300 q-30 -8 -44 6 M370 300 q30 -8 44 6" stroke="${furD}" stroke-width="4" fill="none" stroke-linecap="round" opacity="0.6"/>` +
    moodFx(e, 300, 60)
  );
};

// ═══ Obecná postava (nové postavy bez ručního návrhu) ═══════════════════════

const generic = (id: string, canSpeak: boolean): Art => {
  const r = seeded(id);
  const skins = [SKIN.light, SKIN.mid, SKIN.tan, SKIN.warm, "#f6d7bd", "#c68c63"];
  const hairs = ["#2e2118", "#6a4426", "#b8773a", "#d8c9a2", "#8a8f99", "#1c1c26"];
  const skin = skins[Math.floor(r() * skins.length)]!;
  const hairColor = hairs[Math.floor(r() * hairs.length)]!;
  const style = Math.floor(r() * 4); // 0 krátké, 1 dlouhé, 2 plešatý + věnec, 3 čepice
  const build = 250 + Math.floor(r() * 70);
  const beard = r() > 0.72;
  const glasses = r() > 0.78;
  return (e, [main, second]) => {
    const pose = poseFor(e, 448, build / 2 - 12);
    const hair = (() => {
      switch (style) {
        case 1:
          return shape(path("M168 240 Q140 80 300 74 Q460 80 432 240 Q430 330 400 380 Q410 250 396 190 Q330 170 300 150 Q250 176 204 190 Q190 250 200 380 Q170 330 168 240Z"), hairColor, { sw: 5 });
        case 2:
          return shape(path("M178 236 Q164 196 190 164 Q204 196 204 232Z"), hairColor, { sw: 4 }) + shape(path("M422 236 Q436 196 410 164 Q396 196 396 232Z"), hairColor, { sw: 4 });
        case 3:
          return shape(path("M172 190 Q176 64 300 60 Q424 64 428 190 Q300 150 172 190Z"), main, { sw: 5 }) + shape(rect(166, 168, 268, 30, 14), shade(main, -0.25), { sw: 5 });
        default:
          return shape(path("M176 226 Q150 90 300 80 Q450 90 424 226 Q420 160 360 138 Q300 170 236 140 Q184 164 176 226Z"), hairColor, { sw: 5 });
      }
    })();
    const beardSvg = beard ? shape(path("M182 252 Q184 350 300 360 Q416 350 418 252 Q404 296 300 298 Q196 296 182 252Z"), shade(hairColor, -0.05), { sw: 5 }) : "";
    const glassesSvg = glasses
      ? `<circle cx="248" cy="228" r="31" fill="#cfe9ff" fill-opacity="0.3" stroke="${INK}" stroke-width="6"/><circle cx="352" cy="228" r="31" fill="#cfe9ff" fill-opacity="0.3" stroke="${INK}" stroke-width="6"/><path d="M279 226 H321" stroke="${INK}" stroke-width="6"/>`
      : "";
    return (
      groundShadow() +
      legs({ pants: second, shoe: "#f0f0f0", sole: main }) +
      torso(main, build) +
      `<path d="M262 392 Q300 428 338 392" fill="none" stroke="${shade(main, -0.3)}" stroke-width="12" stroke-linecap="round"/>` +
      neck(skin) +
      arms(pose, main, skin, { cuff: shade(main, -0.25) }) +
      head({ skin }, e) +
      beardSvg +
      hair +
      faceFeatures(e, { browColor: shade(hairColor, -0.1), lipColor: canSpeak ? "#8a2f3b" : "#8a2f3b" }) +
      glassesSvg +
      moodFx(e)
    );
  };
};

// ═══ Vstupní bod ════════════════════════════════════════════════════════════

const DESIGNS: Record<string, { art: Art; fallback: [string, string] }> = {
  "trener-bohous": { art: bohous, fallback: ["#1d3557", "#e63946"] },
  "brankar-ivan": { art: ivan, fallback: ["#2a9d8f", "#264653"] },
  "kapitanka-dasa": { art: dasa, fallback: ["#f4a261", "#1d3557"] },
  "pokladnik-mirek": { art: mirek, fallback: ["#8d99ae", "#edf2f4"] },
  "spravce-haluska": { art: haluska, fallback: ["#6c584c", "#adc178"] },
  "rival-kral": { art: kral, fallback: ["#d4af37", "#111111"] },
  "maskot-offik": { art: offik, fallback: ["#8b5a2b", "#1d3557"] },
};

/** Id postav, které mají ruční návrh (ostatní dostanou obecnou postavu z palety). */
export const DESIGNED_CHARACTERS = Object.keys(DESIGNS);

/**
 * Vestavěný sprite postavy (600×900, průhledné pozadí). Barvy bere z palety postavy v datech;
 * u ručně navržených postav je výchozí paleta shodná s datovou.
 */
export function characterSprite(character: Pick<Character, "id" | "canSpeak" | "visual"> | null, id: string, expression: Expression, opts: { mouthClosed?: boolean } = {}): string {
  return withClosedMouth(!!opts.mouthClosed, () => drawSprite(character, id, expression));
}

function drawSprite(character: Pick<Character, "id" | "canSpeak" | "visual"> | null, id: string, expression: Expression): string {
  const design = DESIGNS[id];
  const given = (character?.visual.palette ?? []).filter(isHex);
  if (design) {
    const pal: [string, string] = [given[0] ?? design.fallback[0], given[1] ?? design.fallback[1]];
    return sprite(design.art(expression, pal));
  }
  const pal: [string, string] = [given[0] ?? "#4a6fa5", given[1] ?? mix(given[0] ?? "#4a6fa5", "#10182c", 0.6)];
  return sprite(generic(id, character?.canSpeak ?? true)(expression, pal));
}
