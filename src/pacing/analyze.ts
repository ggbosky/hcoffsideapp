import type { Character, EpisodeScript, PacingSummary, WorldState } from "../domain";
import type { AudioConfig } from "../audio";
import type { PacingConfig } from "./config";
import { episodeTimeline, type EpisodeTimeline, type TimedShot } from "./estimate";

/*
 * Pacing & Length Guard – čistá kontrola scénáře (nic neukládá).
 *
 * Hlídá:
 *  - délku dílu vůči cíli (~480 s): mimo toleranci varování, mimo tvrdou toleranci chyba,
 *  - příliš dlouhé repliky (sekundy i slova) a monology jedné postavy,
 *  - „mrtvá místa“: úseky, kde se v obraze nic nezmění (žádný střih na jiný záběr či obsazení,
 *    žádný nový mluvčí, žádná nová scéna s tabulí),
 *  - dlouhé záběry, dlouhé scény, málo scén a chudé popisy akce.
 * Výsledkem je skóre 0–100, stav pass / warn / fail a seznam nálezů s návrhem opravy.
 */

export type PacingSeverity = "error" | "warn" | "info";
export type PacingIssueCode =
  | "too_short"
  | "too_long"
  | "line_too_long"
  | "monologue"
  | "static_stretch"
  | "shot_too_long"
  | "scene_too_long"
  | "few_scenes"
  | "thin_action";

export interface PacingIssue {
  code: PacingIssueCode;
  severity: PacingSeverity;
  sceneNumber: number | null;
  shotNumber: number | null;
  lineIndex: number | null;
  /** Čas v dílu (s), kde nález začíná. */
  at: number | null;
  message: string;
  suggestion: string;
  /** Opraví to automatické dělení (pacing --fix). */
  autoFixable: boolean;
}

export interface PacingStats {
  totalSec: number;
  targetSec: number;
  ratio: number;
  scenes: number;
  shots: number;
  lines: number;
  avgShotSec: number;
  longestShotSec: number;
  longestLineSec: number;
  longestStaticSec: number;
  /** Změny v obraze za minutu (střih, nový mluvčí, scéna). */
  changesPerMinute: number;
  wordsPerMinute: number;
  /** Podíl času, kdy někdo mluví. */
  speechShare: number;
}

export interface PacingReport {
  version: 1;
  episodeId: string;
  checkedAt: string;
  measured: boolean;
  status: "pass" | "warn" | "fail";
  score: number;
  stats: PacingStats;
  scenes: { sceneNumber: number; locationId: string; start: number; duration: number; shots: number; lines: number; longestStaticSec: number }[];
  issues: PacingIssue[];
  settings: Pick<PacingConfig, "tolerance" | "hardTolerance" | "maxLineSec" | "maxStaticSec" | "maxSceneSec" | "enforce">;
}

export interface PacingInput {
  episode: EpisodeScript;
  characters: Character[];
  world: Pick<WorldState, "series">;
  config: PacingConfig;
  audio: Pick<AudioConfig, "timeline" | "narration">;
  now: string;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (s: number) => `${r1(s)} s`;
const mmss = (sec: number) => {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const PENALTY: Record<PacingSeverity, number> = { error: 20, warn: 6, info: 1 };
/** Jeden typ nálezu sníží skóre nejvýš o tolik bodů (aby 20 dlouhých replik nesmazalo všechno ostatní). */
const MAX_PENALTY_PER_CODE = 30;

export const targetSecFor = (config: PacingConfig, world: Pick<WorldState, "series">) => config.targetSec ?? world.series.targetEpisodeLengthSec;

export function analyzePacing(input: PacingInput): PacingReport {
  const { episode, characters, config } = input;
  const timeline = episodeTimeline(episode, { charsPerSecond: config.charsPerSecond, audio: input.audio, characters, world: input.world });
  const target = targetSecFor(config, input.world);
  const issues: PacingIssue[] = [];
  const name = (id: string) => {
    const c = characters.find((x) => x.id === id);
    return c ? (c.nickname ?? c.name) : id;
  };
  const add = (i: Omit<PacingIssue, "sceneNumber" | "shotNumber" | "lineIndex" | "at" | "autoFixable"> & Partial<PacingIssue>) =>
    issues.push({ sceneNumber: null, shotNumber: null, lineIndex: null, at: null, autoFixable: false, ...i });

  // ── 1. délka dílu ──
  const total = timeline.total;
  const ratio = target > 0 ? total / target : 1;
  const minSec = config.minSec ?? null;
  if (minSec !== null && total < minSec) {
    add({
      code: "too_short",
      severity: "error",
      message: `Díl je kratší než povinné minimum: ${mmss(total)} z nejméně ${mmss(minSec)} (cíl ${mmss(target)}).`,
      suggestion: `Přidej aspoň ${Math.ceil(minSec - total)} s děje – vedlejší linku, reakce postav, další scénu; nebo vygeneruj díl znovu.`,
    });
  } else if (ratio < 1 - config.tolerance) {
    const hard = ratio < 1 - config.hardTolerance;
    add({
      code: "too_short",
      severity: hard ? "error" : "warn",
      message: `Díl je krátký: ${mmss(total)} z cílových ${mmss(target)} (${Math.round(ratio * 100)} %).`,
      suggestion: `Přidej ${Math.round(target - total)} s děje – vedlejší linku, reakce postav, další scénu; generátor má cíl ${target} s.`,
    });
  } else if (ratio > 1 + config.tolerance) {
    const hard = ratio > 1 + config.hardTolerance;
    add({
      code: "too_long",
      severity: hard ? "error" : "warn",
      message: `Díl je dlouhý: ${mmss(total)} z cílových ${mmss(target)} (${Math.round(ratio * 100)} %).`,
      suggestion: `Zkrať o ${Math.round(total - target)} s – vyškrtni vatu, slouč podobné scény, zkrať monology.`,
    });
  }

  // ── 2. repliky a monology ──
  const allShots = timeline.scenes.flatMap((s) => s.shots);
  const allLines = allShots.flatMap((s) => s.lines);
  for (const l of allLines) {
    const overSec = l.duration > config.maxLineSec;
    const overWords = l.words > config.maxLineWords;
    if (overSec || overWords) {
      add({
        code: "line_too_long",
        // Replika přes 3× limit (např. 24 s) je chyba – tak dlouhý záběr bez střihu obraz „zabije“.
        severity: l.duration > config.maxLineSec * 3 ? "error" : "warn",
        sceneNumber: l.sceneNumber,
        shotNumber: l.shotNumber,
        lineIndex: l.lineIndex,
        at: l.start,
        message: `Replika postavy ${name(l.characterId)} trvá ${fmt(l.duration)} (${l.words} slov): „${truncate(l.text, 60)}“`,
        suggestion: `Rozděl na kratší repliky (max. ${config.maxLineSec} s / ${config.maxLineWords} slov) se střihem nebo reakcí posluchače.`,
        autoFixable: true,
      });
    }
  }
  let run: typeof allLines = [];
  const flushRun = () => {
    if (run.length > config.maxMonologueLines) {
      const first = run[0]!;
      add({
        code: "monologue",
        severity: "warn",
        sceneNumber: first.sceneNumber,
        shotNumber: first.shotNumber,
        lineIndex: first.lineIndex,
        at: first.start,
        message: `${name(first.characterId)} mluví ${run.length}× po sobě (${fmt(run.at(-1)!.start + run.at(-1)!.duration - first.start)}).`,
        suggestion: "Vlož reakci jiné postavy, otázku nebo akci – dialog má být ping-pong.",
      });
    }
  };
  for (const l of allLines) {
    if (run.length && run[0]!.characterId !== l.characterId) {
      flushRun();
      run = [];
    }
    run.push(l);
  }
  flushRun();

  // ── 3. mrtvá místa (žádná změna v obraze) ──
  const changes = visualChanges(timeline);
  const gaps = staticGaps(changes, timeline);
  for (const g of gaps.filter((x) => x.duration > config.maxStaticSec)) {
    const shot = shotAt(timeline, g.start);
    const fixable = Boolean(shot && shot.lines.length > 0);
    add({
      code: "static_stretch",
      severity: "warn",
      sceneNumber: shot?.sceneNumber ?? null,
      shotNumber: shot?.shotNumber ?? null,
      at: g.start,
      message: `${mmss(g.start)}–${mmss(g.start + g.duration)}: ${fmt(g.duration)} se v obraze nic nezmění (stejný záběr, mluvčí i scéna).`,
      suggestion: fixable
        ? "Rozděl záběr: detail na mluvčího, přes rameno, reakce posluchače – nebo přidej akci či tabuli."
        : "Přidej akci, střih nebo tabuli (rozhodnutí, kasa, hlasování), případně záběr zkrať.",
      autoFixable: fixable,
    });
  }

  // ── 4. záběry, scény, akce ──
  for (const sh of allShots) {
    if (sh.duration > config.maxShotSec) {
      add({
        code: "shot_too_long",
        severity: "info",
        sceneNumber: sh.sceneNumber,
        shotNumber: sh.shotNumber,
        at: sh.start,
        message: `Záběr ${sh.sceneNumber}.${sh.shotNumber} trvá ${fmt(sh.duration)}.`,
        suggestion: `Záběry ideálně 3–${config.maxShotSec} s; delší rozděl na víc úhlů.`,
        autoFixable: sh.lines.length > 1 || sh.lines.length === 0,
      });
    }
    if (sh.action.trim().length < config.minActionChars) {
      add({
        code: "thin_action",
        severity: "info",
        sceneNumber: sh.sceneNumber,
        shotNumber: sh.shotNumber,
        at: sh.start,
        message: `Záběr ${sh.sceneNumber}.${sh.shotNumber} nemá skoro žádný popis akce („${sh.action.trim()}“).`,
        suggestion: "Popiš, co postavy dělají (pohyb, gesto, rekvizita) – obraz pak žije i bez dialogu.",
      });
    }
  }
  for (const sc of timeline.scenes) {
    if (sc.duration > config.maxSceneSec) {
      add({
        code: "scene_too_long",
        severity: "warn",
        sceneNumber: sc.sceneNumber,
        at: sc.start,
        message: `Scéna ${sc.sceneNumber} trvá ${mmss(sc.duration)} na jednom místě.`,
        suggestion: `Rozděl ji změnou lokace nebo času (max. ${mmss(config.maxSceneSec)}), nebo přidej zvrat.`,
      });
    }
  }
  const minScenes = Math.max(1, Math.round(config.minScenes * Math.min(1, target / 480)));
  if (timeline.scenes.length < minScenes) {
    add({
      code: "few_scenes",
      severity: "warn",
      message: `Díl má jen ${timeline.scenes.length} scény (doporučeno aspoň ${minScenes} pro ${mmss(target)}).`,
      suggestion: "Plný díl potřebuje víc míst a časů dne – střídání lokací drží tempo.",
    });
  }

  // ── skóre a souhrn ──
  const byCode = new Map<string, number>();
  for (const i of issues) byCode.set(i.code, Math.min(MAX_PENALTY_PER_CODE, (byCode.get(i.code) ?? 0) + PENALTY[i.severity]));
  const score = Math.max(0, 100 - [...byCode.values()].reduce((a, b) => a + b, 0));
  const status = issues.some((i) => i.severity === "error") ? "fail" : issues.some((i) => i.severity === "warn") ? "warn" : "pass";

  const speech = allLines.reduce((s, l) => s + l.duration, 0);
  const words = allLines.reduce((s, l) => s + l.words, 0);
  const minutes = Math.max(total / 60, 1 / 60);
  const severityRank: Record<PacingSeverity, number> = { error: 0, warn: 1, info: 2 };
  issues.sort((a, b) => severityRank[a.severity] - severityRank[b.severity] || (a.at ?? -1) - (b.at ?? -1));

  return {
    version: 1,
    episodeId: episode.id,
    checkedAt: input.now,
    measured: timeline.measured,
    status,
    score,
    stats: {
      totalSec: r1(total),
      targetSec: target,
      ratio: r2(ratio),
      scenes: timeline.scenes.length,
      shots: allShots.length,
      lines: allLines.length,
      avgShotSec: r1(allShots.length ? allShots.reduce((s, x) => s + x.duration, 0) / allShots.length : 0),
      longestShotSec: r1(Math.max(0, ...allShots.map((s) => s.duration))),
      longestLineSec: r1(Math.max(0, ...allLines.map((l) => l.duration))),
      longestStaticSec: r1(Math.max(0, ...gaps.map((g) => g.duration))),
      changesPerMinute: r1(changes.length / minutes),
      wordsPerMinute: Math.round(words / minutes),
      speechShare: r2(total > 0 ? speech / total : 0),
    },
    scenes: timeline.scenes.map((sc) => ({
      sceneNumber: sc.sceneNumber,
      locationId: sc.locationId,
      start: r1(sc.start),
      duration: r1(sc.duration),
      shots: sc.shots.length,
      lines: sc.shots.reduce((s, x) => s + x.lines.length, 0),
      longestStaticSec: r1(Math.max(0, ...gaps.filter((g) => g.start >= sc.start - 0.001 && g.start < sc.start + sc.duration).map((g) => g.duration))),
    })),
    issues,
    settings: {
      tolerance: config.tolerance,
      hardTolerance: config.hardTolerance,
      maxLineSec: config.maxLineSec,
      maxStaticSec: config.maxStaticSec,
      maxSceneSec: config.maxSceneSec,
      enforce: config.enforce,
    },
  };
}

/** Okamžiky, kdy se obraz viditelně změní: nová scéna, střih na jiný úhel/obsazení, nový mluvčí. */
export function visualChanges(timeline: EpisodeTimeline): number[] {
  const at: number[] = [];
  if (timeline.intro) at.push(timeline.intro.start);
  let prevShot: TimedShot | null = null;
  let prevSpeaker: string | null = null;
  for (const scene of timeline.scenes) {
    at.push(scene.start);
    prevShot = null;
    prevSpeaker = null;
    for (const shot of scene.shots) {
      const differs = !prevShot || prevShot.shotType !== shot.shotType || prevShot.cast.join("|") !== shot.cast.join("|");
      if (differs) at.push(shot.start);
      for (const l of shot.lines) {
        if (l.characterId !== prevSpeaker) at.push(l.start);
        prevSpeaker = l.characterId;
      }
      prevShot = shot;
    }
  }
  if (timeline.outro) at.push(timeline.outro.start);
  return [...new Set(at.map((t) => Math.round(t * 1000) / 1000))].sort((a, b) => a - b);
}

function staticGaps(changes: number[], timeline: EpisodeTimeline): { start: number; duration: number }[] {
  // Výzva k hlasování na konci je celoobrazovková tabule – nepočítá se jako mrtvé místo.
  const end = timeline.outro ? timeline.outro.start : timeline.total;
  const points = [...changes.filter((c) => c < end), end];
  const gaps: { start: number; duration: number }[] = [];
  for (let i = 0; i < points.length - 1; i++) gaps.push({ start: points[i]!, duration: points[i + 1]! - points[i]! });
  return gaps;
}

function shotAt(timeline: EpisodeTimeline, t: number): TimedShot | null {
  for (const sc of timeline.scenes) for (const sh of sc.shots) if (t >= sh.start - 0.001 && t < sh.start + sh.duration) return sh;
  return null;
}

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** Krátký souhrn pro uložení do dílu (EpisodeScript.pacing). */
export function pacingSummary(report: PacingReport, autoSplit: PacingSummary["autoSplit"] = null): PacingSummary {
  const count = (s: PacingSeverity) => report.issues.filter((i) => i.severity === s).length;
  return {
    checkedAt: report.checkedAt,
    status: report.status,
    score: report.score,
    measured: report.measured,
    estimatedSec: report.stats.totalSec,
    targetSec: report.stats.targetSec,
    issues: { error: count("error"), warn: count("warn"), info: count("info") },
    autoSplit,
  };
}

const SEVERITY_LABEL: Record<PacingSeverity, string> = { error: "❌ chyba", warn: "⚠️ varování", info: "ℹ️ tip" };
const STATUS_LABEL = { pass: "✅ v pořádku", warn: "⚠️ s výhradami", fail: "❌ neprošlo" } as const;

/** Report kontroly tempa v Markdownu (pacing-report.md, CLI `pacing`). */
export function formatPacingReport(r: PacingReport): string {
  const s = r.stats;
  const lines = [
    `# Kontrola tempa a délky – ${r.episodeId}`,
    "",
    `**Výsledek:** ${STATUS_LABEL[r.status]} · skóre **${r.score}/100** · ${r.measured ? "změřeno z audia" : "odhad z textu (před namluvením)"}`,
    "",
    "| Ukazatel | Hodnota |",
    "|---|---|",
    `| Délka / cíl | ${mmss(s.totalSec)} / ${mmss(s.targetSec)} (${Math.round(s.ratio * 100)} %) |`,
    `| Scény / záběry / repliky | ${s.scenes} / ${s.shots} / ${s.lines} |`,
    `| Průměrný záběr | ${s.avgShotSec} s (nejdelší ${s.longestShotSec} s) |`,
    `| Nejdelší replika | ${s.longestLineSec} s |`,
    `| Nejdelší úsek beze změny obrazu | ${s.longestStaticSec} s (limit ${r.settings.maxStaticSec} s) |`,
    `| Změn v obraze za minutu | ${s.changesPerMinute} |`,
    `| Tempo řeči | ${s.wordsPerMinute} slov/min, mluví se ${Math.round(s.speechShare * 100)} % času |`,
    "",
    "## Scény",
    "",
    "| Scéna | Lokace | Začátek | Délka | Záběry | Repliky | Nejdelší statický úsek |",
    "|---|---|---|---|---|---|---|",
    ...r.scenes.map((sc) => `| ${sc.sceneNumber} | ${sc.locationId} | ${mmss(sc.start)} | ${mmss(sc.duration)} | ${sc.shots} | ${sc.lines} | ${sc.longestStaticSec} s |`),
    "",
    `## Nálezy (${r.issues.length})`,
    "",
    ...(r.issues.length
      ? r.issues.map(
          (i) =>
            `- ${SEVERITY_LABEL[i.severity]}${i.sceneNumber !== null ? ` · scéna ${i.sceneNumber}${i.shotNumber !== null ? `, záběr ${i.shotNumber}` : ""}` : ""}${i.at !== null ? ` · ${mmss(i.at)}` : ""}: ${i.message}\n  → ${i.suggestion}${i.autoFixable ? " *(opraví `pacing --fix`)*" : ""}`,
        )
      : ["- Žádné nálezy."]),
    "",
  ];
  return lines.join("\n");
}
