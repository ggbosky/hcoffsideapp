import type { EpisodeScript } from "../domain";
import type { AudioConfig } from "./config";
import type { MusicCue, SfxCue } from "./manifest";
import type { Timeline } from "./timeline";
import { framesToSeconds } from "./wav";

/*
 * Z volného textu `soundNotes` (např. „Úvodní znělka, ranní ptáci, vzdálené škrábání bruslí.“)
 * udělá časové značky pro hudbu a zvukové efekty. Samotné zvuky zatím nevznikají –
 * manifest říká, CO a KDY má zaznít; soubory doplní knihovna SFX / hudební generátor.
 */

/** Krátké hudební akcenty (stinger) – patří do SFX jako jednorázový zvuk, ne jako podkres. */
const STINGER = /(akcent|akord|úder|stinger|ťuk|švih)/i;
const MUSIC = /(hudb|hudeb|znělk|podkres|melodi|motiv|jingle|píse|písn|fanfár|dechovk|kytar|klavír|varhan|orchestr|beat|rytm)/i;
const AMBIENCE = /(atmosfér|ambient|šum|ruch|v pozadí|vzdálen|dav|tribun|fanoušk|vítr|déšť|ptác|ptáci|cvrč|hluk|ozvěn|bzuč|hučen)/i;
const MUSIC_STOP = /(^ticho$|bez hudby|hudba utichne|hudba stop)/i;

/** Rozdělí poznámky na jednotlivé zvuky. */
export function splitSoundNotes(notes: string): string[] {
  return notes
    .split(/[,;]|\.(?:\s|$)/)
    .map((s) => s.trim().replace(/\.$/, ""))
    .filter((s) => s.length > 1);
}

export type SoundKind = "music" | "music-stop" | "ambience" | "one-shot";

export function classifySound(fragment: string): SoundKind {
  if (MUSIC_STOP.test(fragment)) return "music-stop";
  if (STINGER.test(fragment)) return "one-shot";
  if (MUSIC.test(fragment)) return "music";
  if (AMBIENCE.test(fragment)) return "ambience";
  return "one-shot";
}

export interface CuePlan {
  sfx: SfxCue[];
  music: MusicCue[];
  duckingRegions: { startTimeSeconds: number; endTimeSeconds: number }[];
}

export function planCues(
  episode: Pick<EpisodeScript, "scenes">,
  timeline: Timeline,
  config: AudioConfig,
  speech: { startTimeSeconds: number; endTimeSeconds: number }[],
): CuePlan {
  const sr = timeline.sampleRate;
  const sec = (frames: number) => framesToSeconds(frames, sr);
  const sfx: SfxCue[] = [];
  const music: MusicCue[] = [];
  const m = config.music;
  const musicCue = (id: string, description: string, sceneNumber: number | null, start: number, end: number): MusicCue => ({
    id,
    description,
    sceneNumber,
    gainDb: m.gainDb,
    ducking: true,
    duckingGainDb: m.duckingGainDb,
    fadeInSec: m.fadeInSec,
    fadeOutSec: m.fadeOutSec,
    audioFilePath: null,
    startTimeSeconds: start,
    endTimeSeconds: end,
    durationSeconds: round3(end - start),
  });

  // Znělka pod úvodem a pod výzvou k hlasování.
  if (timeline.intro) {
    const end = timeline.scenes[0] ? sec(timeline.scenes[0].startFrame) : sec(timeline.intro.frames);
    music.push(musicCue("music-theme-intro", m.themeLabel, null, 0, end));
  }

  let first = true;
  for (const scene of episode.scenes) {
    const st = timeline.scenes.find((s) => s.sceneNumber === scene.sceneNumber);
    if (!st) continue;
    const sceneStart = sec(st.startFrame);
    const sceneEnd = sec(st.startFrame + st.frames);
    const musicBefore = music.length;
    // Střih: krátký „švih“ těsně před začátkem každé další scény (drží tempo a pozornost).
    if (!first && config.sfx.transitions) {
      const start = Math.max(0, round3(sceneStart - 0.35));
      sfx.push({
        id: `sfx-transition-s${pad(scene.sceneNumber)}`,
        sceneNumber: scene.sceneNumber,
        shotNumber: 0,
        description: "Přechod mezi scénami",
        kind: "one-shot",
        gainDb: config.sfx.transitionGainDb,
        audioFilePath: null,
        startTimeSeconds: start,
        endTimeSeconds: round3(start + 0.7),
        durationSeconds: 0.7,
      });
    }
    first = false;
    let open: MusicCue | null = null;
    const closeOpen = (at: number) => {
      if (open) {
        open.endTimeSeconds = at;
        open.durationSeconds = round3(at - open.startTimeSeconds);
        if (open.durationSeconds > 0) music.push(open);
        open = null;
      }
    };

    for (const shot of scene.shots) {
      const sht = st.shots.find((s) => s.shotNumber === shot.shotNumber);
      if (!sht) continue;
      const start = sec(sht.startFrame);
      const end = sec(sht.startFrame + sht.frames);
      splitSoundNotes(shot.soundNotes).forEach((fragment, i) => {
        const kind = classifySound(fragment);
        const id = `s${pad(scene.sceneNumber)}-sh${pad(shot.shotNumber)}-${i + 1}`;
        if (kind === "music-stop") return closeOpen(start);
        if (kind === "music") {
          closeOpen(start);
          open = musicCue(`music-${id}`, fragment, scene.sceneNumber, start, sceneEnd);
          return;
        }
        const oneShotEnd = Math.min(end, round3(start + config.sfx.oneShotMaxSec));
        const cueEnd = kind === "ambience" ? end : oneShotEnd;
        sfx.push({
          id: `sfx-${id}`,
          sceneNumber: scene.sceneNumber,
          shotNumber: shot.shotNumber,
          description: fragment,
          kind,
          gainDb: kind === "ambience" ? config.sfx.gainDb - 6 : config.sfx.gainDb,
          audioFilePath: null,
          startTimeSeconds: start,
          endTimeSeconds: cueEnd,
          durationSeconds: round3(cueEnd - start),
        });
      });
    }
    closeOpen(sceneEnd);
    // Scéna bez vlastní hudby dostane tichý podkres (napětí / klidný podle obsahu scény).
    if (config.music.bedUnderScenes && music.length === musicBefore && sceneEnd > sceneStart) {
      const desc = `Podkres scény – ${scene.timeOfDay === "night" ? "noc, " : ""}${scene.summary}`;
      music.push({ ...musicCue(`music-bed-s${pad(scene.sceneNumber)}`, desc, scene.sceneNumber, sceneStart, sceneEnd), gainDb: config.music.bedGainDb });
    }
  }

  if (timeline.outro) {
    const lastScene = timeline.scenes.at(-1);
    const start = lastScene ? sec(lastScene.startFrame + lastScene.frames) : sec(timeline.outro.startFrame);
    music.push(musicCue("music-theme-outro", m.themeLabel, null, start, sec(timeline.totalFrames)));
    if (config.sfx.voteDing) {
      const at = sec(timeline.outro.startFrame);
      sfx.push({
        id: "sfx-vote",
        sceneNumber: lastScene?.sceneNumber ?? 0,
        shotNumber: 0,
        description: "Cink – výzva k hlasování",
        kind: "one-shot",
        gainDb: config.sfx.gainDb - 4,
        audioFilePath: null,
        startTimeSeconds: at,
        endTimeSeconds: round3(at + 1.4),
        durationSeconds: 1.4,
      });
    }
  }

  return { sfx, music, duckingRegions: mergeRegions(speech, config.music.releaseSec) };
}

/** Sloučí úseky řeči, mezi kterými je mezera kratší než `gap` (hudba se mezi nimi nevytahuje nahoru). */
export function mergeRegions(regions: { startTimeSeconds: number; endTimeSeconds: number }[], gap: number) {
  const sorted = [...regions].sort((a, b) => a.startTimeSeconds - b.startTimeSeconds);
  const out: { startTimeSeconds: number; endTimeSeconds: number }[] = [];
  for (const r of sorted) {
    const last = out.at(-1);
    if (last && r.startTimeSeconds - last.endTimeSeconds <= gap) last.endTimeSeconds = Math.max(last.endTimeSeconds, r.endTimeSeconds);
    else out.push({ ...r });
  }
  return out;
}

const pad = (n: number) => String(n).padStart(2, "0");
const round3 = (n: number) => Math.round(n * 1000) / 1000;
