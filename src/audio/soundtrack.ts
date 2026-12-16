import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AudioConfig } from "./config";
import type { MusicCue, SfxCue } from "./manifest";
import { dbToGain, floatToPcm16, LOOPING_SFX, moodForMusic, musicLoop, pcm16ToFloat, sfxForDescription, sfxSound, type MusicMood, type SfxKind } from "./synth";
import { encodeWav, monoFormat } from "./wav";

/*
 * Mixážní pult: dialogová stopa + generovaná hudba (ztlumená pod řečí) + zvukové efekty → episode-mix.wav.
 * Smyčky hudby a efekty se uloží i samostatně (audio/music, audio/sfx) a doplní se do manifestu.
 */

export interface SoundtrackInput {
  /** Celá dialogová stopa (PCM 16 bit mono) – repliky a vypravěč. */
  dialoguePcm: Buffer;
  sampleRate: number;
  music: MusicCue[];
  sfx: SfxCue[];
  /** Úseky řeči, pod kterými se hudba ztlumí. */
  duckingRegions: { startTimeSeconds: number; endTimeSeconds: number }[];
  config: AudioConfig;
  /** Vlastní skladby podle druhu (assets/music); jinak se hudba generuje. */
  musicTracks?: Partial<Record<MusicMood, Float32Array>>;
  audioDir: string;
  rel: (file: string) => string;
}

export interface SoundtrackResult {
  music: MusicCue[];
  sfx: SfxCue[];
  mixPath: string;
  stats: { musicCues: number; sfxCues: number; skippedSfx: string[] };
}

export async function renderSoundtrack(input: SoundtrackInput): Promise<SoundtrackResult> {
  const { sampleRate: sr, config } = input;
  const mix = pcm16ToFloat(input.dialoguePcm);
  const total = mix.length;
  const at = (sec: number) => Math.max(0, Math.min(total, Math.round(sec * sr)));

  // Ducking: obálka po 10 ms blocích, plynulý náběh/návrat (attack/release).
  const blk = Math.max(1, Math.round(sr / 100));
  const duck = new Float32Array(Math.ceil(total / blk) + 1).fill(1);
  const duckLin = dbToGain(config.music.duckingGainDb);
  for (const r of input.duckingRegions) for (let b = Math.floor(at(r.startTimeSeconds) / blk); b <= Math.floor(at(r.endTimeSeconds) / blk) && b < duck.length; b++) duck[b] = duckLin;
  const coef = (sec: number) => (sec > 0 ? 1 - Math.exp(-0.01 / sec) : 1);
  const attack = coef(config.music.attackSec);
  const release = coef(config.music.releaseSec);
  let g = 1;
  for (let b = 0; b < duck.length; b++) {
    const target = duck[b]!;
    g += (target - g) * (target < g ? attack : release);
    duck[b] = g;
  }

  const musicDir = path.join(input.audioDir, "music");
  const sfxDir = path.join(input.audioDir, "sfx");
  const written = new Map<string, string>();
  const stem = async (dir: string, name: string, buf: Float32Array) => {
    const key = `${dir}/${name}`;
    const hit = written.get(key);
    if (hit) return hit;
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${name}.wav`);
    await writeFile(file, encodeWav(floatToPcm16(buf), monoFormat(sr)));
    const r = input.rel(file);
    written.set(key, r);
    return r;
  };

  // ── hudba ──
  const music: MusicCue[] = [];
  for (const cue of input.music) {
    if (!config.music.enabled) {
      music.push(cue);
      continue;
    }
    const mood: MusicMood = cue.id.startsWith("music-theme") ? "theme" : moodForMusic(cue.description);
    const own = input.musicTracks?.[mood];
    const loop = own ?? musicLoop(mood, sr, config.music.bpm);
    const s = at(cue.startTimeSeconds);
    const e = at(cue.endTimeSeconds);
    const gain = dbToGain(cue.gainDb);
    const fi = Math.max(1, Math.round(cue.fadeInSec * sr));
    const fo = Math.max(1, Math.round(cue.fadeOutSec * sr));
    for (let i = s; i < e; i++) {
      const k = i - s;
      const fade = Math.min(1, k / fi, (e - i) / fo);
      mix[i]! += loop[k % loop.length]! * gain * fade * duck[Math.floor(i / blk)]!;
    }
    music.push({ ...cue, audioFilePath: await stem(musicDir, own ? `${mood}-vlastni` : mood, loop) });
  }

  // ── efekty ──
  const sfx: SfxCue[] = [];
  const skipped: string[] = [];
  for (const cue of input.sfx) {
    const kind: SfxKind | null = config.sfx.enabled ? sfxForDescription(cue.description) : null;
    if (!kind) {
      if (config.sfx.enabled) skipped.push(cue.description);
      sfx.push(cue);
      continue;
    }
    const sound = sfxSound(kind, sr);
    const s = at(cue.startTimeSeconds);
    const gain = dbToGain(cue.gainDb);
    const looping = cue.kind === "ambience" || LOOPING_SFX.has(kind);
    const len = looping ? Math.max(0, at(cue.endTimeSeconds) - s) : Math.min(sound.length, Math.round(Math.max(config.sfx.oneShotMaxSec, 0.5) * sr));
    const fade = Math.round(0.25 * sr);
    for (let k = 0; k < len && s + k < total; k++) {
      const env = looping ? Math.min(1, k / fade, (len - k) / fade) : Math.min(1, (len - k) / Math.round(0.05 * sr));
      mix[s + k]! += sound[k % sound.length]! * gain * env;
    }
    sfx.push({ ...cue, audioFilePath: await stem(sfxDir, kind, sound) });
  }

  const file = path.join(input.audioDir, "episode-mix.wav");
  await writeFile(file, encodeWav(floatToPcm16(mix), monoFormat(sr)));
  return { music, sfx, mixPath: input.rel(file), stats: { musicCues: music.filter((m) => m.audioFilePath).length, sfxCues: sfx.filter((x) => x.audioFilePath).length, skippedSfx: skipped } };
}
