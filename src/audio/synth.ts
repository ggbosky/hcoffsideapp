/**
 * Procedurální hudba a zvukové efekty: vše se syntetizuje přímo v kódu (žádné knihovny zvuků,
 * žádné licence, funguje offline i v prohlížeči). Výstupem jsou mono vzorky Float32 v rozsahu ±1.
 *
 * Hudba = krátké smyčky (8 taktů), které se při mixu skládají za sebe:
 *   theme   – znělka (bicí, basa, arpeggio, melodie) pod úvodem a výzvou k hlasování,
 *   bed     – jemný podkres pod scénami (plocha + tiché arpeggio), aby díl „nestál“,
 *   tension – napětí (moll, pulzující basa) pro noční/dramatické scény.
 * Efekty se vybírají podle slov v `soundNotes` (píšťalka, puk, dav, houkačka…), viz `sfxForDescription`.
 */

export type MusicMood = "theme" | "bed" | "tension";
export type SfxKind =
  | "whoosh"
  | "horn"
  | "whistle"
  | "puck"
  | "skate"
  | "crowd"
  | "cheer"
  | "ding"
  | "phone"
  | "knock"
  | "engine"
  | "footsteps"
  | "crash"
  | "stinger"
  | "rustle"
  | "tick"
  | "click"
  | "rain"
  | "birds"
  | "drip";

const TAU = Math.PI * 2;
const midiHz = (m: number) => 440 * 2 ** ((m - 69) / 12);

/** Deterministický generátor šumu (stejný výstup při každém běhu → stabilní cache a testy). */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2147483648 - 1;
  };
}

/** Přičte do bufferu notu: `fn(t, i)` vrací vzorek pro čas od začátku noty. */
function add(buf: Float32Array, sr: number, startSec: number, durSec: number, fn: (t: number) => number, gain = 1) {
  const s = Math.max(0, Math.round(startSec * sr));
  const n = Math.min(buf.length - s, Math.round(durSec * sr));
  for (let i = 0; i < n; i++) buf[s + i]! += fn(i / sr) * gain;
}

/** Obálka: náběh, exponenciální dozvuk, krátké doznění na konci (bez lupnutí). */
const env = (t: number, dur: number, attack: number, decay: number) => {
  const a = t < attack ? t / attack : 1;
  const d = Math.exp(-(t - Math.min(t, attack)) * decay);
  const r = t > dur - 0.02 ? Math.max(0, (dur - t) / 0.02) : 1;
  return a * d * r;
};

/** Jednopólová dolní propust (in place). */
function lowpass(buf: Float32Array, sr: number, cutoff: number) {
  const k = 1 - Math.exp((-TAU * cutoff) / sr);
  let y = 0;
  for (let i = 0; i < buf.length; i++) buf[i] = y += k * (buf[i]! - y);
}

function highpass(buf: Float32Array, sr: number, cutoff: number) {
  const k = Math.exp((-TAU * cutoff) / sr);
  let prevX = 0;
  let y = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = buf[i]!;
    y = k * (y + x - prevX);
    prevX = x;
    buf[i] = y;
  }
}

function normalize(buf: Float32Array, peak = 0.8): Float32Array {
  let max = 0;
  for (const v of buf) max = Math.max(max, Math.abs(v));
  if (max > 0) for (let i = 0; i < buf.length; i++) buf[i]! *= peak / max;
  return buf;
}

// ── nástroje ─────────────────────────────────────────────────────────────────

function kick(buf: Float32Array, sr: number, at: number, gain: number) {
  let phase = 0;
  add(buf, sr, at, 0.32, (t) => {
    phase += (TAU * (48 + 95 * Math.exp(-t * 28))) / sr;
    return Math.sin(phase) * Math.exp(-t * 9);
  }, gain);
}

function clap(buf: Float32Array, sr: number, at: number, gain: number, noise: () => number) {
  let prev = 0;
  add(buf, sr, at, 0.18, (t) => {
    const n = noise();
    const hp = n - prev * 0.7;
    prev = n;
    const burst = t < 0.03 ? 0.6 + 0.4 * Math.sin(t * 900) : 1;
    return hp * Math.exp(-t * 22) * burst;
  }, gain);
}

function hat(buf: Float32Array, sr: number, at: number, gain: number, noise: () => number) {
  let prev = 0;
  add(buf, sr, at, 0.05, (t) => {
    const n = noise();
    const hp = n - prev;
    prev = n;
    return hp * Math.exp(-t * 70);
  }, gain);
}

function bass(buf: Float32Array, sr: number, at: number, dur: number, midi: number, gain: number) {
  const f = midiHz(midi);
  add(buf, sr, at, dur, (t) => {
    const tri = (2 / Math.PI) * Math.asin(Math.sin(TAU * f * t));
    return (0.7 * tri + 0.5 * Math.sin(TAU * f * 0.5 * t)) * env(t, dur, 0.005, 3);
  }, gain);
}

function pluck(buf: Float32Array, sr: number, at: number, dur: number, midi: number, gain: number, decay = 6) {
  const f = midiHz(midi);
  add(buf, sr, at, dur, (t) => {
    const s = Math.sin(TAU * f * t) + 0.35 * Math.sin(TAU * 2 * f * t) + 0.12 * Math.sin(TAU * 3 * f * t);
    return s * env(t, dur, 0.004, decay);
  }, gain);
}

/** Plocha (pad): rozladěné „pily“ z několika harmonických, pomalý náběh. */
function pad(buf: Float32Array, sr: number, at: number, dur: number, notes: number[], gain: number) {
  for (const m of notes) {
    for (const detune of [-0.004, 0, 0.0045]) {
      const f = midiHz(m) * (1 + detune);
      add(buf, sr, at, dur, (t) => {
        let s = 0;
        for (let h = 1; h <= 5; h++) s += Math.sin(TAU * f * h * t) / h;
        const a = Math.min(1, t / 0.35) * Math.min(1, (dur - t) / 0.3);
        return s * Math.max(0, a);
      }, gain / (notes.length * 3));
    }
  }
}

// ── hudební smyčky ───────────────────────────────────────────────────────────

const PROGRESSIONS: Record<MusicMood, { root: number; chord: number[] }[]> = {
  // C – G – Am – F (vesele, „sportovní přenos“)
  theme: [
    { root: 36, chord: [60, 64, 67] },
    { root: 43, chord: [59, 62, 67] },
    { root: 45, chord: [57, 60, 64] },
    { root: 41, chord: [57, 60, 65] },
  ],
  bed: [
    { root: 36, chord: [60, 64, 67] },
    { root: 45, chord: [57, 60, 64] },
    { root: 41, chord: [57, 60, 65] },
    { root: 43, chord: [59, 62, 67] },
  ],
  // Am – F – Dm – E (napětí)
  tension: [
    { root: 33, chord: [57, 60, 64] },
    { root: 29, chord: [57, 60, 65] },
    { root: 38, chord: [57, 62, 65] },
    { root: 40, chord: [56, 59, 64] },
  ],
};

/** Melodie znělky (MIDI, null = pauza), osminy přes 2 takty, opakuje se. */
const HOOK: (number | null)[] = [72, null, 72, 74, 76, null, 74, 72, 71, null, 67, null, 69, 71, 72, null];

const loopCache = new Map<string, Float32Array>();

/** Smyčka 8 taktů pro danou náladu (v cache podle vzorkovací frekvence). */
export function musicLoop(mood: MusicMood, sampleRate: number, bpm = 112): Float32Array {
  const key = `${mood}|${sampleRate}|${bpm}`;
  const hit = loopCache.get(key);
  if (hit) return hit;
  const sr = sampleRate;
  const beat = 60 / (mood === "tension" ? bpm * 0.85 : bpm);
  const bars = 8;
  const buf = new Float32Array(Math.round(bars * 4 * beat * sr));
  const noise = rng(mood === "theme" ? 7 : mood === "bed" ? 11 : 13);
  const prog = PROGRESSIONS[mood];
  for (let bar = 0; bar < bars; bar++) {
    const { root, chord } = prog[Math.floor(bar / 2) % prog.length]!;
    const t0 = bar * 4 * beat;
    if (mood === "theme") {
      pad(buf, sr, t0, 4 * beat, chord, 0.22);
      for (let b = 0; b < 4; b++) {
        if (b === 0 || b === 2) kick(buf, sr, t0 + b * beat, 0.9);
        if (b === 1 || b === 3) clap(buf, sr, t0 + b * beat, 0.28, noise);
        for (let e = 0; e < 2; e++) hat(buf, sr, t0 + (b + e / 2) * beat, e ? 0.12 : 0.07, noise);
        bass(buf, sr, t0 + b * beat, beat * 0.9, root + (b === 2 ? 12 : 0), 0.45);
        bass(buf, sr, t0 + (b + 0.5) * beat, beat * 0.4, root + 12, 0.25);
      }
      [0, 1, 2, 1, 0, 1, 2, 1].forEach((ci, e) => pluck(buf, sr, t0 + (e * beat) / 2, beat * 0.5, chord[ci]! + 12, 0.16, 9));
      const half = (bar % 2) * 8;
      for (let e = 0; e < 8; e++) {
        const m = HOOK[half + e];
        if (m !== null && m !== undefined && bar % 4 < 2) pluck(buf, sr, t0 + (e * beat) / 2, beat * 0.9, m, 0.3, 4);
      }
    } else if (mood === "bed") {
      pad(buf, sr, t0, 4 * beat, chord, 0.3);
      bass(buf, sr, t0, beat * 3.5, root + 12, 0.22);
      [0, 2, 1, 2].forEach((ci, q) => pluck(buf, sr, t0 + q * beat, beat, chord[ci]! + 12, 0.1, 5));
      for (let b = 0; b < 4; b++) hat(buf, sr, t0 + (b + 0.5) * beat, 0.04, noise);
    } else {
      pad(buf, sr, t0, 4 * beat, chord.map((m) => m - 12), 0.32);
      for (let e = 0; e < 8; e++) bass(buf, sr, t0 + (e * beat) / 2, beat * 0.35, root + 12, e % 2 ? 0.2 : 0.32);
      for (let b = 0; b < 4; b++) hat(buf, sr, t0 + b * beat, 0.06, noise);
      if (bar % 2 === 1) pluck(buf, sr, t0 + 3 * beat, beat * 2, chord[2]! + 12, 0.12, 2);
    }
  }
  lowpass(buf, sr, mood === "theme" ? 7000 : 4000);
  highpass(buf, sr, 30);
  normalize(buf, 0.8);
  loopCache.set(key, buf);
  return buf;
}

// ── zvukové efekty ───────────────────────────────────────────────────────────

/** Šum přes pásmovou propust s proměnnou frekvencí (state-variable filtr). */
function sweptNoise(sr: number, dur: number, cutoff: (t: number) => number, amp: (t: number) => number, q = 0.6, seed = 3) {
  const noise = rng(seed);
  const out = new Float32Array(Math.round(dur * sr));
  let low = 0;
  let band = 0;
  for (let i = 0; i < out.length; i++) {
    const t = i / sr;
    const f = 2 * Math.sin((Math.PI * Math.min(cutoff(t), sr / 6)) / sr);
    const high = noise() - low - q * band;
    band += f * high;
    low += f * band;
    out[i] = band * amp(t);
  }
  return out;
}

const sfxCache = new Map<string, Float32Array>();

/** Syntetizovaný zvukový efekt (mono, normalizovaný). */
export function sfxSound(kind: SfxKind, sampleRate: number): Float32Array {
  const key = `${kind}|${sampleRate}`;
  const hit = sfxCache.get(key);
  if (hit) return hit;
  const sr = sampleRate;
  const make = (dur: number) => new Float32Array(Math.round(dur * sr));
  let buf: Float32Array;
  switch (kind) {
    case "whoosh":
      buf = sweptNoise(sr, 0.7, (t) => 250 + 3200 * Math.sin((Math.PI * t) / 0.7) ** 2, (t) => Math.sin((Math.PI * t) / 0.7) ** 1.5, 0.5, 5);
      break;
    case "horn": {
      // hokejová houkačka: dvě „pily“ s lehkým vibratem, filtrovaně
      buf = make(1.8);
      for (const f of [155, 233, 311]) {
        let phase = 0;
        add(buf, sr, 0, 1.8, (t) => {
          phase += (f * (1 + 0.006 * Math.sin(TAU * 5.5 * t))) / sr;
          const saw = 2 * (phase - Math.floor(phase + 0.5));
          return saw * Math.min(1, t / 0.06) * Math.min(1, (1.8 - t) / 0.25);
        }, 0.35);
      }
      lowpass(buf, sr, 1800);
      break;
    }
    case "whistle": {
      buf = make(0.75);
      const noise = rng(17);
      add(buf, sr, 0, 0.75, (t) => {
        const trill = 1 + 0.05 * Math.sign(Math.sin(TAU * 28 * t));
        return (Math.sin(TAU * 2900 * trill * t) * 0.8 + noise() * 0.12) * Math.min(1, t / 0.02) * Math.min(1, (0.75 - t) / 0.08);
      });
      break;
    }
    case "puck": {
      buf = make(0.25);
      const noise = rng(19);
      let prev = 0;
      add(buf, sr, 0, 0.012, () => {
        const n = noise();
        const hp = n - prev;
        prev = n;
        return hp * 1.2;
      });
      let phase = 0;
      add(buf, sr, 0, 0.2, (t) => {
        phase += (TAU * (190 * Math.exp(-t * 12) + 70)) / sr;
        return Math.sin(phase) * Math.exp(-t * 25);
      }, 0.9);
      break;
    }
    case "skate": {
      const one = sweptNoise(sr, 0.45, (t) => 2500 + 2500 * t, (t) => Math.sin((Math.PI * t) / 0.45) ** 2, 0.8, 23);
      buf = make(1.1);
      buf.set(one, 0);
      for (let i = 0; i < one.length; i++) buf[i + Math.round(0.55 * sr)]! += one[i]! * 0.8;
      break;
    }
    case "crowd":
    case "cheer": {
      const dur = kind === "cheer" ? 2.6 : 4;
      buf = make(dur);
      for (let v = 0; v < 6; v++) {
        const voice = sweptNoise(sr, dur, (t) => 500 + 180 * v + 150 * Math.sin(TAU * (0.7 + v * 0.13) * t), () => 1, 1.2, 31 + v);
        for (let i = 0; i < buf.length; i++) {
          const t = i / sr;
          const shape = kind === "cheer" ? Math.min(1, t / 0.4) * Math.min(1, (dur - t) / 1.2) : Math.min(1, t / 0.5, (dur - t) / 0.5);
          buf[i]! += voice[i]! * shape * (0.6 + 0.4 * Math.sin(TAU * (1.7 + v * 0.31) * t + v));
        }
      }
      break;
    }
    case "ding": {
      buf = make(1.4);
      add(buf, sr, 0, 1.4, (t) => (Math.sin(TAU * 1318.5 * t) + 0.4 * Math.sin(TAU * 2637 * t) + 0.15 * Math.sin(TAU * 3951 * t)) * env(t, 1.4, 0.003, 3.5));
      add(buf, sr, 0.12, 1.2, (t) => Math.sin(TAU * 1975.5 * t) * env(t, 1.2, 0.003, 3.5), 0.6);
      break;
    }
    case "phone": {
      buf = make(1.2);
      add(buf, sr, 0, 1.2, (t) => {
        const on = t % 0.6 < 0.45 ? 1 : 0;
        const f = Math.floor(t * 20) % 2 ? 1000 : 1250;
        return Math.sin(TAU * f * t) * on;
      }, 0.5);
      break;
    }
    case "knock": {
      buf = make(0.6);
      const noise = rng(41);
      for (const at of [0, 0.17, 0.34]) {
        let phase = 0;
        add(buf, sr, at, 0.12, (t) => {
          phase += (TAU * 130) / sr;
          return (Math.sin(phase) + noise() * 0.3) * Math.exp(-t * 40);
        });
      }
      break;
    }
    case "engine": {
      buf = make(2.4);
      let p1 = 0;
      let p2 = 0;
      add(buf, sr, 0, 2.4, (t) => {
        p1 += (46 * (1 + 0.02 * Math.sin(TAU * 0.8 * t))) / sr;
        p2 += 92.5 / sr;
        const saw = 2 * (p1 - Math.floor(p1 + 0.5)) + 0.5 * (2 * (p2 - Math.floor(p2 + 0.5)));
        return saw * (0.75 + 0.25 * Math.sin(TAU * 11 * t)) * Math.min(1, t / 0.2, (2.4 - t) / 0.2);
      });
      lowpass(buf, sr, 600);
      break;
    }
    case "footsteps": {
      buf = make(2);
      const noise = rng(43);
      for (let k = 0; k < 4; k++) {
        let phase = 0;
        add(buf, sr, 0.1 + k * 0.45, 0.15, (t) => {
          phase += (TAU * 95) / sr;
          return (Math.sin(phase) * 0.8 + noise() * 0.35) * Math.exp(-t * 30);
        }, k % 2 ? 0.8 : 1);
      }
      break;
    }
    case "crash": {
      buf = sweptNoise(sr, 0.9, (t) => 4000 * Math.exp(-t * 3) + 300, (t) => Math.exp(-t * 5), 0.4, 47);
      let phase = 0;
      add(buf, sr, 0, 0.3, (t) => {
        phase += (TAU * (110 * Math.exp(-t * 6) + 40)) / sr;
        return Math.sin(phase) * Math.exp(-t * 12);
      }, 0.8);
      break;
    }
    case "rustle": {
      const noise = rng(53);
      buf = sweptNoise(sr, 0.6, (t) => 3500 + 1500 * Math.sin(TAU * 7 * t), (t) => (0.4 + 0.6 * Math.abs(noise())) * Math.sin((Math.PI * t) / 0.6), 0.9, 59);
      break;
    }
    case "tick": {
      buf = make(2);
      const noise = rng(61);
      for (let k = 0; k < 4; k++) add(buf, sr, k * 0.5, 0.03, (t) => (Math.sin(TAU * (k % 2 ? 2200 : 2600) * t) + noise() * 0.5) * Math.exp(-t * 180));
      break;
    }
    case "click": {
      buf = make(0.08);
      const noise = rng(67);
      add(buf, sr, 0, 0.06, (t) => (Math.sin(TAU * 1800 * t) * 0.6 + noise()) * Math.exp(-t * 120));
      break;
    }
    case "rain": {
      buf = sweptNoise(sr, 3, () => 2200, () => 0.5, 1.4, 71);
      const noise = rng(73);
      for (let k = 0; k < 40; k++) {
        const at = (k * 0.0731 * 997) % 2.9;
        add(buf, sr, at, 0.02, (t) => noise() * Math.exp(-t * 300), 1.5);
      }
      break;
    }
    case "birds": {
      buf = make(2.4);
      [0.1, 0.25, 0.9, 1.05, 1.2, 1.9].forEach((at, k) => {
        let phase = 0;
        add(buf, sr, at, 0.09, (t) => {
          phase += (TAU * (3000 + 1600 * (t / 0.09) + (k % 3) * 300)) / sr;
          return Math.sin(phase) * Math.sin((Math.PI * t) / 0.09);
        }, k % 2 ? 0.7 : 1);
      });
      break;
    }
    case "drip": {
      buf = make(0.35);
      let phase = 0;
      add(buf, sr, 0, 0.3, (t) => {
        phase += (TAU * (900 + 1400 * Math.min(1, t / 0.04))) / sr;
        return Math.sin(phase) * Math.exp(-t * 18);
      });
      break;
    }
    case "stinger": {
      buf = make(1.6);
      for (const m of [60, 64, 67, 72]) pluck(buf, sr, 0, 1.6, m, 0.3, 2.5);
      bass(buf, sr, 0, 1.2, 36, 0.5);
      break;
    }
  }
  normalize(buf, 0.85);
  sfxCache.set(key, buf);
  return buf;
}

/** Efekty, které se v mixu opakují po celou dobu cue (smyčka), místo jednorázového přehrání. */
export const LOOPING_SFX: ReadonlySet<SfxKind> = new Set(["crowd", "engine", "tick", "rain", "birds"]);

const SFX_RULES: [RegExp, SfxKind][] = [
  [/přechod/, "whoosh"],
  [/píšťal|odpísk/, "whistle"],
  [/houkač|siréna|klakson|gólov|fanfár/, "horn"],
  [/jásot|potlesk|aplaus|ová(c|n)|skandov/, "cheer"],
  [/dav|tribun|fanoušk|ruch|hospodsk|hlučn/, "crowd"],
  [/puk|střel|hokejk|odpal|plácn|mantinel/, "puck"],
  [/brusl|kluziš|na ledě|led skříp/, "skate"],
  [/telefon|mobil|vyzván/, "phone"],
  [/cink|zvonek|notifik|ding|zpráv|kalkulačk|pípn|pípán/, "ding"],
  [/klep|dveř|zaklep/, "knock"],
  [/rolb|motor|pračk|bzučen|hučen|generátor|vrčen|reflektor/, "engine"],
  [/krok/, "footsteps"],
  [/rána|bouch|pád|řinč|třísk|žuchnut|prasknut|žbluňk/, "crash"],
  [/akcent|akord|úder|stinger|komick|švih|tón/, "stinger"],
  [/šust/, "rustle"],
  [/tikán|tikot|hodin/, "tick"],
  [/déšť|dešt/, "rain"],
  [/ptác|ptáci|cvrlik/, "birds"],
  [/kapk|kapán|kohoutk/, "drip"],
  [/cvak|klapán|klávesnic|škráb|fix|připínáč|klik|vrzán|srkn|ťuk/, "click"],
];

/** Vybere syntetizovaný efekt podle popisu ze scénáře; null = zvuk, který (zatím) neumíme. */
export function sfxForDescription(description: string): SfxKind | null {
  const d = description.toLowerCase();
  for (const [re, kind] of SFX_RULES) if (re.test(d)) return kind;
  return null;
}

/** Nálada hudby pro cue podle popisu a scény. */
export function moodForMusic(description: string, context = ""): MusicMood {
  const d = `${description} ${context}`.toLowerCase();
  if (/znělk|fanfár|jingle|dechovk|hymn|vesel|energ/.test(description.toLowerCase())) return "theme";
  if (/napět|napj|tajem|hroz|strach|panik|noc|tm[aě]|záhad|zvrat|drama|výpadek/.test(d)) return "tension";
  return "bed";
}

/** Převod na 16bit PCM s měkkým limiterem (žádné ořezání špiček). */
export function floatToPcm16(buf: Float32Array): Buffer {
  const out = Buffer.alloc(buf.length * 2);
  for (let i = 0; i < buf.length; i++) {
    let x = buf[i]!;
    const a = Math.abs(x);
    if (a > 0.85) x = Math.sign(x) * (0.85 + 0.15 * Math.tanh((a - 0.85) / 0.15));
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, x)) * 32767), i * 2);
  }
  return out;
}

export function pcm16ToFloat(pcm: Buffer, out?: Float32Array): Float32Array {
  const n = pcm.length >> 1;
  const buf = out ?? new Float32Array(n);
  for (let i = 0; i < n; i++) buf[i] = pcm.readInt16LE(i * 2) / 32768;
  return buf;
}

export const dbToGain = (db: number) => 10 ** (db / 20);
