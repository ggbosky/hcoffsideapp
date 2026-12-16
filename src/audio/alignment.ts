import { encodeWav, monoFormat } from "./wav";

/**
 * Rozstřihání jedné nahrávky celého dílu na klipy podle scénáře.
 *
 * Člověk čte věty za sebou a mezi nimi dělá pauzy. Nahrávku proto nejdřív zbavíme ticha na kraji,
 * najdeme v ní pauzy a pak dynamickým programováním vybereme N−1 řezů tak, aby délka každého kusu
 * co nejlíp odpovídala délce věty (počet znaků) a řezy padly do co nejdelších pauz. Kdyby pauz
 * nebylo dost, řez se „vynutí“ uprostřed řeči na místě, kde ho čekáme – a upozorní se na to.
 */

export interface AlignUnit {
  key: string;
  text: string;
}

export interface AlignOptions {
  /** Nejkratší ticho, které se bere jako pauza mezi větami (s). */
  minPauseSec?: number;
}

export interface AlignedUnit {
  key: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  /** Délka podle počtu znaků při průměrném tempu nahrávky. */
  expectedSec: number;
  /** Zda řez před touto větou padl do skutečné pauzy, nebo byl vynucený. */
  cutBefore: "start" | "pause" | "forced";
  pauseBeforeSec: number;
  /** Surové PCM (mono 16 bit) hotového klipu – bez ticha, jen s krátkou rezervou. */
  pcm: Buffer;
}

export interface AlignReport {
  sampleRate: number;
  recordingSec: number;
  speechSec: number;
  units: number;
  pausesFound: number;
  pausesNeeded: number;
  forcedCuts: number;
  /** Průměrné tempo: sekund řeči na znak (vč. režie věty). */
  secPerChar: number;
  warnings: string[];
  perUnit: Omit<AlignedUnit, "pcm">[];
}

export interface AlignResult {
  units: AlignedUnit[];
  report: AlignReport;
}

const FRAME_SEC = 0.01;
const GRID_SEC = 0.3;
const MIN_SPEECH_RUN_SEC = 0.04;
/** Každá věta má „režii“ (nádech, začátek věty) – přičítá se k počtu znaků. */
const CHAR_OVERHEAD = 6;
const FORCED_PENALTY = 2;

interface Cand {
  /** Čas řeči (s), tj. součet délek řeči před řezem. */
  s: number;
  /** Vzorek, kde končí předchozí klip, a kde začíná další. */
  a: number;
  b: number;
  len: number;
  penalty: number;
  kind: "start" | "pause" | "forced" | "end";
}

export function alignRecording(samples: Int16Array, sampleRate: number, units: AlignUnit[], opts: AlignOptions = {}): AlignResult {
  const N = units.length;
  if (N === 0) throw new AlignmentError("Scénář nemá žádné věty k namluvení.");
  const minPause = opts.minPauseSec ?? 0.45;
  const frameLen = Math.round(sampleRate * FRAME_SEC);
  const nFrames = Math.floor(samples.length / frameLen);
  if (nFrames < 50) throw new AlignmentError("Nahrávka je příliš krátká.");

  // 1) Hlasitost po 10 ms (dBFS).
  const db = new Float64Array(nFrames);
  for (let f = 0; f < nFrames; f++) {
    let sum = 0;
    const off = f * frameLen;
    for (let i = 0; i < frameLen; i++) {
      const v = samples[off + i]! / 32768;
      sum += v * v;
    }
    db[f] = 10 * Math.log10(sum / frameLen + 1e-12);
  }
  const sorted = Float64Array.from(db).sort();
  const pct = (p: number) => sorted[Math.min(nFrames - 1, Math.floor(p * nFrames))]!;
  const floor = pct(0.1);
  const loud = pct(0.95);
  if (loud < -55) throw new AlignmentError("Nahrávka je téměř tichá – zkontroluj, že je v ní hlas (a že nemá nulovou hlasitost).");
  // Práh mezi šumem pozadí a řečí; omezený, aby neutekl při velmi tiché/hlučné nahrávce.
  const thr = Math.min(loud - 12, Math.max(loud - 40, floor + 0.3 * (loud - floor)));

  // 2) Maska řeči; krátké „cvaknutí“ v tichu nesmí rozbít pauzu.
  const speech = new Uint8Array(nFrames);
  for (let f = 0; f < nFrames; f++) speech[f] = db[f]! > thr ? 1 : 0;
  const minRun = Math.max(1, Math.round(MIN_SPEECH_RUN_SEC / FRAME_SEC));
  for (let f = 0; f < nFrames; ) {
    if (!speech[f]) {
      f++;
      continue;
    }
    let e = f;
    while (e < nFrames && speech[e]) e++;
    if (e - f < minRun) for (let k = f; k < e; k++) speech[k] = 0;
    f = e;
  }
  let first = 0;
  while (first < nFrames && !speech[first]) first++;
  let last = nFrames - 1;
  while (last > first && !speech[last]) last--;
  if (first >= last) throw new AlignmentError("V nahrávce se nepodařilo najít řeč.");
  const end = last + 1;

  // 3) Pauzy (tichá místa ≥ minPause) uvnitř řeči.
  const minPauseFrames = Math.round(minPause / FRAME_SEC);
  const pauseMask = new Uint8Array(nFrames);
  const pauses: { from: number; to: number }[] = [];
  for (let f = first; f < end; ) {
    if (speech[f]) {
      f++;
      continue;
    }
    let e = f;
    while (e < end && !speech[e]) e++;
    if (e - f >= minPauseFrames) {
      pauses.push({ from: f, to: e });
      for (let k = f; k < e; k++) pauseMask[k] = 1;
    }
    f = e;
  }
  // Kumulativní čas řeči (v rámcích): pauzy se nepočítají, krátká tichá místa uvnitř vět ano.
  const cum = new Int32Array(nFrames + 1);
  for (let f = 0; f < nFrames; f++) cum[f + 1] = cum[f]! + (f >= first && f < end && !pauseMask[f] ? 1 : 0);
  const totalSpeech = cum[end]! * FRAME_SEC;

  // 4) Kandidáti na řez: skutečné pauzy + mřížka vynucených řezů.
  const cands: Cand[] = [
    {
      s: 0,
      a: first * frameLen,
      b: first * frameLen,
      len: 0,
      penalty: 0,
      kind: "start",
    },
  ];
  const real: Cand[] = pauses.map((p) => ({
    s: cum[p.from]! * FRAME_SEC,
    a: p.from * frameLen,
    b: p.to * frameLen,
    len: (p.to - p.from) * FRAME_SEC,
    penalty: 0.8 * (1 - Math.min(1, ((p.to - p.from) * FRAME_SEC) / 1.2)),
    kind: "pause",
  }));
  const forced: Cand[] = [];
  const frameAtSpeech = (sSec: number) => {
    const target = Math.round(sSec / FRAME_SEC);
    let lo = first;
    let hi = end;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid]! < target) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  for (let s = GRID_SEC; s < totalSpeech - 0.1; s += GRID_SEC) {
    if (real.some((r) => Math.abs(r.s - s) < GRID_SEC / 2)) continue;
    const f = frameAtSpeech(s);
    if (pauseMask[f]) continue;
    forced.push({
      s,
      a: f * frameLen,
      b: f * frameLen,
      len: 0,
      penalty: FORCED_PENALTY,
      kind: "forced",
    });
  }
  const mid = [...real, ...forced].sort((x, y) => x.s - y.s);
  cands.push(...mid);
  cands.push({
    s: totalSpeech,
    a: end * frameLen,
    b: end * frameLen,
    len: 0,
    penalty: 0,
    kind: "end",
  });
  const M = cands.length;

  // 5) Očekávaná délka každé věty podle počtu znaků.
  const weights = units.map((u) => u.text.length + CHAR_OVERHEAD);
  const W = weights.reduce((a, b) => a + b, 0);
  const secPerWeight = totalSpeech / W;
  const expected = weights.map((w) => w * secPerWeight);

  // 6) Dynamické programování: dp[i][j] = nejlepší cena, když i vět je hotových a poslední končí řezem j.
  const INF = 1e18;
  const dp: Float64Array[] = Array.from({ length: N + 1 }, () => new Float64Array(M).fill(INF));
  const from: Int32Array[] = Array.from({ length: N + 1 }, () => new Int32Array(M).fill(-1));
  dp[0]![0] = 0;
  for (let i = 1; i <= N; i++) {
    const exp = expected[i - 1]!;
    const minDur = Math.max(0.12, exp * 0.25);
    const maxDur = exp * 4 + 2;
    const prev = dp[i - 1]!;
    const cur = dp[i]!;
    for (let j = 1; j < M; j++) {
      const isEnd = j === M - 1;
      if (isEnd !== (i === N)) continue; // poslední věta končí na konci nahrávky, ostatní ne
      for (let k = j - 1; k >= 0; k--) {
        const dur = cands[j]!.s - cands[k]!.s;
        if (dur > maxDur) break;
        if (dur < minDur || prev[k]! >= INF) continue;
        const c = prev[k]! + Math.abs(Math.log(dur / exp)) + cands[j]!.penalty;
        if (c < cur[j]!) {
          cur[j] = c;
          from[i]![j] = k;
        }
      }
    }
  }

  const warnings: string[] = [];
  const chosen: number[] = new Array<number>(N + 1).fill(0); // chosen[i] = index řezu za i-tou větou
  if (dp[N]![M - 1]! >= INF) {
    // Nouzově: poměrné rozdělení podle počtu znaků.
    warnings.push(
      "Nahrávku se nepodařilo spolehlivě přiřadit k větám (délky se příliš liší od scénáře) – rozdělena poměrně podle délky textu. Zkontroluj, že je přečtený celý scénář a v pořadí.",
    );
    let acc = 0;
    chosen[0] = 0;
    for (let i = 1; i < N; i++) {
      acc += weights[i - 1]!;
      const sTarget = acc * secPerWeight;
      let best = 1;
      for (let j = 1; j < M - 1; j++) if (Math.abs(cands[j]!.s - sTarget) < Math.abs(cands[best]!.s - sTarget)) best = j;
      chosen[i] = best;
    }
    chosen[N] = M - 1;
  } else {
    chosen[N] = M - 1;
    for (let i = N; i >= 1; i--) chosen[i - 1] = from[i]![chosen[i]!]!;
  }

  // 7) Klipy: od konce předchozí pauzy po začátek další, s krátkou rezervou do ticha.
  const out: AlignedUnit[] = [];
  const padMax = Math.round(sampleRate * 0.08);
  const fade = Math.round(sampleRate * 0.006);
  for (let i = 0; i < N; i++) {
    const c0 = cands[chosen[i]!]!;
    const c1 = cands[chosen[i + 1]!]!;
    const padHead = Math.min(padMax, Math.floor((c0.b - c0.a) / 2));
    const padTail = Math.min(padMax, Math.floor((c1.b - c1.a) / 2));
    const startSample = Math.max(0, c0.b - padHead);
    const endSample = Math.min(samples.length, c1.a + padTail);
    const len = Math.max(1, endSample - startSample);
    const buf = Buffer.alloc(len * 2);
    for (let k = 0; k < len; k++) {
      let v = samples[startSample + k]!;
      if (k < fade) v = Math.round((v * k) / fade);
      else if (k >= len - fade) v = Math.round((v * (len - 1 - k)) / fade);
      buf.writeInt16LE(v, k * 2);
    }
    const kind = i === 0 ? "start" : c0.kind === "forced" ? "forced" : "pause";
    out.push({
      key: units[i]!.key,
      startSec: startSample / sampleRate,
      endSec: endSample / sampleRate,
      durationSec: len / sampleRate,
      expectedSec: expected[i]!,
      cutBefore: kind,
      pauseBeforeSec: i === 0 ? 0 : (c0.b - c0.a) / sampleRate,
      pcm: buf,
    });
  }

  const forcedCuts = out.filter((u) => u.cutBefore === "forced").length;
  if (forcedCuts) {
    warnings.push(
      `${forcedCuts} z ${N - 1} hranic mezi větami nemá v nahrávce zřetelnou pauzu – střih tam odhadnutý podle délky textu a může být o kousek vedle. Zkus delší pauzy mezi větami, nebo níž nastav minimální pauzu.`,
    );
  }
  const off = out.filter((u) => u.durationSec / u.expectedSec < 0.5 || u.durationSec / u.expectedSec > 2);
  if (off.length)
    warnings.push(
      `${off.length} vět má výrazně jinou délku, než odpovídá textu (např. ${off
        .slice(0, 3)
        .map((u) => u.key)
        .join(", ")}) – zkontroluj, že je v nahrávce přečtené všechno a v pořadí.`,
    );
  if (pauses.length < N - 1 && !forcedCuts) warnings.push(`Pauz je méně (${pauses.length}) než hranic (${N - 1}).`);

  const report: AlignReport = {
    sampleRate,
    recordingSec: samples.length / sampleRate,
    speechSec: totalSpeech,
    units: N,
    pausesFound: pauses.length,
    pausesNeeded: N - 1,
    forcedCuts,
    secPerChar:
      totalSpeech /
      Math.max(
        1,
        units.reduce((n, u) => n + u.text.length, 0),
      ),
    warnings,
    perUnit: out.map(({ pcm: _pcm, ...rest }) => rest),
  };
  return { units: out, report };
}

export class AlignmentError extends Error {
  override readonly name = "AlignmentError";
}

/** Hotový klip jako WAV (mono, frekvence nahrávky). */
export const clipToWav = (u: AlignedUnit, sampleRate: number) => encodeWav(u.pcm, monoFormat(sampleRate));
