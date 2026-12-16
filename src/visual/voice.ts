import { parseWav } from "../audio/wav";

/*
 * Obálka hlasitosti dialogové stopy (nahraný hlas i TTS). Z ní se odvozuje:
 *   - pohyb úst mluvčího (otevřená / zavřená pusa po slabikách),
 *   - časování jednotlivých slov v titulcích (karaoke zvýraznění).
 */

export interface VoiceEnvelope {
  /** Délka jednoho kroku obálky v sekundách. */
  step: number;
  /** Hlasitost v dB (RMS) pro každý krok. */
  db: Float32Array;
  /** Typická hlasitost řeči (95. percentil) – vztažný bod pro prahy. */
  loud: number;
}

const STEP = 0.01;

/** Obálka z WAV (PCM 16 bit, libovolný počet kanálů). */
export function voiceEnvelopeFromWav(buf: Buffer): VoiceEnvelope {
  const wav = parseWav(buf);
  const hop = Math.max(1, Math.round(wav.sampleRate * STEP));
  const n = Math.ceil(wav.frames / hop);
  const db = new Float32Array(n);
  const ch = wav.channels;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    let count = 0;
    const end = Math.min(wav.frames, (i + 1) * hop);
    for (let f = i * hop; f < end; f++) {
      let v = 0;
      for (let c = 0; c < ch; c++) v += wav.data.readInt16LE((f * ch + c) * 2);
      v /= ch * 32768;
      sum += v * v;
      count++;
    }
    db[i] = count ? 10 * Math.log10(sum / count + 1e-10) : -100;
  }
  return { step: hop / wav.sampleRate, db, loud: percentile(db, 0.95) };
}

/** Obálka z hotových hodnot (testy, demo). */
export function voiceEnvelope(db: number[], step = STEP): VoiceEnvelope {
  const arr = Float32Array.from(db);
  return { step, db: arr, loud: percentile(arr, 0.95) };
}

function percentile(a: Float32Array, p: number): number {
  const voiced = [...a].filter((v) => v > -90).sort((x, y) => x - y);
  if (!voiced.length) return -100;
  return voiced[Math.min(voiced.length - 1, Math.floor(p * voiced.length))]!;
}

/** Tichá stopa (např. bez hlasu) se chová jako žádná. */
const audible = (env: VoiceEnvelope | null) => (env && env.loud > -70 ? env : null);

const at = (env: VoiceEnvelope, t: number) => env.db[Math.max(0, Math.min(env.db.length - 1, Math.floor(t / env.step)))] ?? -100;

/** Hlasitost vyhlazená přes okno `win` sekund. */
function smoothed(env: VoiceEnvelope, t: number, win: number): number {
  const k = Math.max(1, Math.round(win / env.step / 2));
  const i0 = Math.floor(t / env.step);
  let sum = 0;
  let c = 0;
  for (let i = i0 - k; i <= i0 + k; i++) {
    if (i < 0 || i >= env.db.length) continue;
    sum += env.db[i]!;
    c++;
  }
  return c ? sum / c : -100;
}

export interface MouthSpan {
  start: number;
  end: number;
  open: boolean;
}

/**
 * Kdy má mluvčí otevřenou pusu: hlas nad prahem a zároveň na „vrcholu slabiky“ (nad průměrem
 * okolí), aby se pusa během souvislé řeči otevírala a zavírala. Časy jsou zarovnané na snímky
 * a každá poloha drží aspoň `minFrames` snímků (žádné blikání).
 */
export function mouthSpans(envIn: VoiceEnvelope | null, start: number, end: number, fps: number, minFrames = 2): MouthSpan[] {
  const env = audible(envIn);
  const f0 = Math.round(start * fps);
  const f1 = Math.round(end * fps);
  if (f1 <= f0) return [];
  // Bez zvuku: pravidelné „mluvení“ zhruba po slabikách.
  const openAt = (f: number): boolean => {
    const t = f / fps;
    if (!env) return Math.floor((f - f0) / 3) % 2 === 0;
    const thr = env.loud - 22;
    const v = smoothed(env, t, 0.04);
    if (v < thr) return false;
    return v >= smoothed(env, t, 0.24) - 1.5;
  };
  const spans: MouthSpan[] = [];
  let f = f0;
  while (f < f1) {
    const open = openAt(f);
    let g = f + 1;
    while (g < f1 && (g - f < minFrames || openAt(g) === open)) g++;
    const last = spans.at(-1);
    if (last && last.open === open) last.end = g / fps;
    else spans.push({ start: f / fps, end: g / fps, open });
    f = g;
  }
  // Krajní úseky přesně na hranice stavu.
  spans[0]!.start = start;
  spans.at(-1)!.end = end;
  return spans;
}

export interface WordTime {
  text: string;
  start: number;
  end: number;
}

/**
 * Časy slov titulku: úsek, kdy je slyšet hlas (bez ticha na začátku a konci repliky), se rozdělí
 * podle délky slov (+ pauza za interpunkcí). Bez zvuku se dělí celá doba titulku.
 */
export function wordTimes(words: string[], start: number, end: number, envIn: VoiceEnvelope | null): WordTime[] {
  const env = audible(envIn);
  if (!words.length) return [];
  let s = start;
  let e = end;
  if (env && end - start > 0.3) {
    const thr = env.loud - 24;
    const voiced = (t: number) => smoothed(env, t, 0.03) >= thr;
    while (s < e - 0.2 && !voiced(s)) s += env.step;
    while (e > s + 0.2 && !voiced(e - env.step)) e -= env.step;
    // Hlas vůbec nenalezen → celé okno.
    if (e - s < 0.2) [s, e] = [start, end];
  }
  const weight = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, "").length + 1.5 + (/[,.;:!?…–]$/.test(w) ? 2.5 : 0));
  const total = weight.reduce((a, b) => a + b, 0);
  const out: WordTime[] = [];
  let t = s;
  words.forEach((text, i) => {
    const d = ((e - s) * weight[i]!) / total;
    out.push({ text, start: t, end: t + d });
    t += d;
  });
  out[0]!.start = Math.min(out[0]!.start, start + 0.05);
  out.at(-1)!.end = end;
  return out;
}

export const _test = { at, smoothed };
