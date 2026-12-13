import type { EpisodeScript, Scene } from "../domain";

/** Časová značka pro YouTube: 0:00, 1:05, 1:02:03 (sekundy zaokrouhlené dolů). */
export function ytTimestamp(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds + 1e-6));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

export interface SceneTiming {
  scene: Scene;
  start: number;
  duration: number;
  end: number;
}

export interface EpisodeTiming {
  /** true = časy ze zvukového studia (přesné); false = odhad z délek záběrů ve scénáři. */
  measured: boolean;
  total: number;
  scenes: SceneTiming[];
  /** Začátek výzvy k hlasování (vypravěč na konci). */
  outroStart: number | null;
}

/**
 * Časová osa dílu pro metadata: z kroku 3 (startTimeSeconds/durationSeconds), a dokud audio
 * nevzniklo, odhad z `durationSec` záběrů – metadata tak jde ukázat už nad samotným scénářem.
 */
export function episodeTiming(episode: EpisodeScript): EpisodeTiming {
  const measured = Boolean(episode.audio) && episode.scenes.every((s) => s.startTimeSeconds !== undefined && s.durationSeconds !== undefined);
  if (measured) {
    const scenes = [...episode.scenes]
      .sort((a, b) => a.startTimeSeconds! - b.startTimeSeconds!)
      .map((scene) => ({ scene, start: scene.startTimeSeconds!, duration: scene.durationSeconds!, end: scene.startTimeSeconds! + scene.durationSeconds! }));
    const outro = episode.audio!.narration.find((n) => n.kind === "outro");
    return { measured, total: episode.audio!.totalDurationSeconds, scenes, outroStart: outro?.startTimeSeconds ?? null };
  }
  let cursor = 0;
  const scenes = episode.scenes.map((scene) => {
    const duration = scene.shots.reduce((sum, sh) => sum + sh.durationSec, 0);
    const t = { scene, start: cursor, duration, end: cursor + duration };
    cursor += duration;
    return t;
  });
  return { measured, total: cursor, scenes, outroStart: null };
}

/** Text bezpečný pro YouTube (bez < a >, bez řídicích znaků, bez dvojitých mezer). */
export function ytText(text: string): string {
  return text
    .replace(/[<>]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
    .replace(/[ \t]+/g, " ")
    .trim();
}

/** Zkrátí text na hranici slova a přidá „…“. */
export function truncate(text: string, max: number): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, Math.max(1, max - 1));
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:–-]+$/, "")}…`;
}

/** První věta / část souhrnu scény – podklad pro název kapitoly. */
export function firstClause(text: string): string {
  const clean = ytText(text).replace(/[„“"]/g, "");
  const m = /^(.+?)([.!?…]|\s[–-]\s|:)(\s|$)/.exec(clean);
  return (m ? m[1]! : clean).trim();
}
