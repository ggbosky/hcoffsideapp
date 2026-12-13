import type { SubtitleCue } from "../visual/plan";

/** Titulky pro úsek osy [start, end): časy se posunou tak, aby úsek začínal v 0. */
export function clipCues(cues: SubtitleCue[], range: { start: number; end: number }): SubtitleCue[] {
  return cues
    .filter((c) => c.end > range.start && c.start < range.end)
    .map((c) => ({ ...c, start: Math.max(c.start, range.start) - range.start, end: Math.min(c.end, range.end) - range.start }));
}

const text = (c: SubtitleCue, showSpeaker: boolean) => (showSpeaker && c.speaker ? `${c.speaker}: ${c.lines.join("\n")}` : c.lines.join("\n"));

export function toSrt(cues: SubtitleCue[], showSpeaker = true): string {
  return cues.map((c, i) => `${i + 1}\n${stamp(c.start, ",")} --> ${stamp(c.end, ",")}\n${text(c, showSpeaker)}\n`).join("\n");
}

export function toVtt(cues: SubtitleCue[], showSpeaker = true): string {
  return `WEBVTT\n\n${cues.map((c) => `${stamp(c.start, ".")} --> ${stamp(c.end, ".")}\n${text(c, showSpeaker)}\n`).join("\n")}`;
}

/** 00:01:02,345 (SRT) / 00:01:02.345 (WebVTT) */
export function stamp(seconds: number, sep: "," | "."): string {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}${sep}${String(ms % 1000).padStart(3, "0")}`;
}
