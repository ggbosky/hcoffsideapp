import { existsSync, statSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AudioManifestSchema, type AudioManifest } from "../audio/manifest";
import type { EpisodeScript, QualityGateCheck, QualityGateResult } from "../domain";
import type { PublicationPackage } from "../publisher/package";
import { probeMp4 } from "../renderer/mp4-probe";
import type { EpisodeVisualPlan } from "../visual/plan";
import type { QualityGateConfig } from "./config";

export * from "./config";

/*
 * Kontrola kvality (Quality Gate, krok 7) – automaticky PŘED tím, než díl postoupí:
 *   • „video hotové“      – existence a velikost audia, replik, videa, titulků a metadat, stopy MP4,
 *                           délka videa (vůči zvukové ose i cíli ~8 min), shoda scén scénáře,
 *                           vizuálního plánu a zvukové osy;
 *   • „čeká na schválení“ – kompletní publikační balíček (soubory, metadata, kapitoly, klipy)
 *                           a výsledek kontroly kvality balíčku z kroku 5.
 * Výsledek se ukládá do dílu (episode.qualityGate) a do OUTPUT_DIR/episodes/<id>/quality-gate.md.
 */

type Status = QualityGateCheck["status"];

class Checks {
  readonly list: QualityGateCheck[] = [];
  add(id: string, label: string, status: Status, detail: string) {
    this.list.push({ id, label, status, detail });
  }
  get status(): Status {
    return this.list.some((c) => c.status === "fail") ? "fail" : this.list.some((c) => c.status === "warn") ? "warn" : "pass";
  }
}

const size = (file: string | null): number | null => {
  if (!file || !existsSync(file)) return null;
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
};
const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} kB`);
const sec = (n: number) => `${n.toFixed(2)} s`;

/** Ověří, že soubor existuje a není prázdný / podezřele malý. */
function fileCheck(c: Checks, id: string, label: string, rel: string | null | undefined, root: string, minBytes: number, missing: Status = "fail"): boolean {
  if (!rel) {
    c.add(id, label, missing, "soubor není uvedený");
    return false;
  }
  const n = size(path.join(root, rel));
  if (n === null) {
    c.add(id, label, missing, `${rel} neexistuje`);
    return false;
  }
  if (n < minBytes) {
    c.add(id, label, "fail", `${rel} má jen ${n} B (min. ${minBytes} B) – prázdný nebo poškozený`);
    return false;
  }
  c.add(id, label, "pass", `${rel} (${kb(n)})`);
  return true;
}

/** Počet titulků v SRT a konec posledního (s). */
export function parseSrtStats(srt: string): { cues: number; lastEndSec: number } {
  let cues = 0;
  let lastEndSec = 0;
  for (const m of srt.matchAll(/(\d+):(\d{2}):(\d{2})[,.](\d{3})\s*-->\s*(\d+):(\d{2}):(\d{2})[,.](\d{3})/g)) {
    cues++;
    const end = Number(m[5]) * 3600 + Number(m[6]) * 60 + Number(m[7]) + Number(m[8]) / 1000;
    lastEndSec = Math.max(lastEndSec, end);
  }
  return { cues, lastEndSec };
}

export interface VideoGateInput {
  episode: EpisodeScript;
  outputRoot: string;
  cfg: QualityGateConfig;
  /** Cílová délka dílu (s) – z config/operations.json, kontroly tempa nebo audia. */
  targetSec: number;
  /** Pevné minimum délky (s) – kratší video kontrolou neprojde (hlavní díl: 480 s = 8 minut). */
  minSec?: number | null;
  now: string;
}

/** Kontrola před fází „video hotové“. */
export async function runVideoGate(input: VideoGateInput): Promise<QualityGateResult> {
  const { episode, outputRoot: root, cfg } = input;
  const c = new Checks();
  const audio = episode.audio;
  const full = episode.video?.full ?? null;

  // ── zvuk ──
  let manifest: AudioManifest | null = null;
  if (!audio) {
    c.add("audio.exists", "Zvuk dílu", "fail", "díl nemá audio");
  } else {
    if (fileCheck(c, "audio.manifest", "Audio manifest", audio.manifestPath, root, cfg.minBytes.metadata)) {
      try {
        manifest = AudioManifestSchema.parse(JSON.parse(await readFile(path.join(root, audio.manifestPath), "utf8")));
      } catch (err) {
        c.add("audio.manifest.valid", "Audio manifest – obsah", "fail", `nejde přečíst: ${(err as Error).message}`);
      }
    }
    fileCheck(c, "audio.mix", "Celá zvuková stopa", audio.fullMixPath, root, cfg.minBytes.audio);
    const lines = episode.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.dialogue));
    const voiced = lines.filter((l) => l.audioFilePath);
    const bad = voiced.filter((l) => (size(path.join(root, l.audioFilePath!)) ?? 0) < cfg.minBytes.audio).map((l) => l.audioFilePath!);
    if (lines.length && voiced.length < lines.length) c.add("audio.lines", "Klipy replik", "fail", `${lines.length - voiced.length} z ${lines.length} replik nemá zvukový klip – přegeneruj audio`);
    else if (bad.length) c.add("audio.lines", "Klipy replik", "fail", `${bad.length} klipů chybí nebo je prázdných (např. ${bad.slice(0, 2).join(", ")})`);
    else c.add("audio.lines", "Klipy replik", "pass", `${voiced.length} klipů v pořádku`);
  }

  // ── video ──
  let videoSec: number | null = null;
  if (!full) {
    c.add("video.file", "Video dílu", "fail", "celé video zatím nevzniklo");
  } else if (fileCheck(c, "video.file", "Video dílu", full.path, root, cfg.minBytes.video)) {
    try {
      const info = await probeMp4(path.join(root, full.path));
      videoSec = info.durationSeconds;
      const v = info.tracks.find((t) => t.handler === "vide");
      const a = info.tracks.find((t) => t.handler === "soun");
      c.add("video.tracks", "Stopy obrazu a zvuku", v && a ? "pass" : "fail", `obraz: ${v ? "ano" : "CHYBÍ"}, zvuk: ${a ? "ano" : "CHYBÍ"}`);
    } catch (err) {
      c.add("video.tracks", "Čitelnost MP4", "fail", `MP4 nejde přečíst: ${(err as Error).message}`);
    }
  }
  if (videoSec !== null && audio) {
    const drift = Math.abs(videoSec - audio.totalDurationSeconds);
    c.add("video.drift", "Délka videa = zvuková osa", drift <= cfg.maxDriftSec ? "pass" : "fail", `video ${sec(videoSec)}, audio ${sec(audio.totalDurationSeconds)} (rozdíl ${drift.toFixed(3)} s, limit ${cfg.maxDriftSec} s)`);
  }
  if (videoSec !== null) {
    const dev = Math.abs(videoSec / input.targetSec - 1);
    const status: Status = dev <= cfg.duration.warnTolerance ? "pass" : dev <= cfg.duration.failTolerance ? "warn" : "fail";
    c.add(
      "video.length",
      "Celková délka dílu",
      status,
      `${sec(videoSec)} vs. cíl ${Math.round(input.targetSec)} s (${videoSec >= input.targetSec ? "+" : "−"}${Math.round(dev * 100)} %, varování nad ±${Math.round(cfg.duration.warnTolerance * 100)} %, chyba nad ±${Math.round(cfg.duration.failTolerance * 100)} %)`,
    );
    if (input.minSec) {
      const ok = videoSec >= input.minSec - 0.5;
      c.add("video.minLength", "Minimální délka dílu", ok ? "pass" : "fail", `${sec(videoSec)} ${ok ? "≥" : "<"} povinné minimum ${Math.round(input.minSec)} s`);
    }
  }

  // ── titulky ──
  const v = episode.video;
  const srtRel = v?.subtitlesPath ?? null;
  const missingSubs: Status = cfg.requireSubtitles ? "fail" : "warn";
  if (fileCheck(c, "subtitles.file", "Titulky (SRT)", srtRel, root, cfg.minBytes.subtitles, missingSubs) && v) {
    const stats = parseSrtStats(await readFile(path.join(root, srtRel!), "utf8"));
    const lineCount = episode.scenes.reduce((n, s) => n + s.shots.reduce((m, sh) => m + sh.dialogue.length, 0), 0);
    const problems: string[] = [];
    if (stats.cues !== v.subtitles) problems.push(`v souboru ${stats.cues} titulků, plán jich uvádí ${v.subtitles}`);
    if (lineCount > 0 && stats.cues === 0) problems.push("soubor neobsahuje žádný titulek");
    if (videoSec !== null && stats.lastEndSec > videoSec + cfg.maxDriftSec) problems.push(`poslední titulek končí v ${sec(stats.lastEndSec)}, video má ${sec(videoSec)}`);
    c.add("subtitles.timeline", "Titulky – počet a časování", problems.length ? "fail" : "pass", problems.length ? problems.join("; ") : `${stats.cues} titulků k ${lineCount} replikám, poslední končí v ${sec(stats.lastEndSec)}`);
  }

  // ── metadata a časová osa scén ──
  let plan: EpisodeVisualPlan | null = null;
  if (fileCheck(c, "metadata.plan", "Vizuální plán (metadata)", v?.planPath, root, cfg.minBytes.metadata)) {
    try {
      plan = JSON.parse(await readFile(path.join(root, v!.planPath), "utf8")) as EpisodeVisualPlan;
    } catch (err) {
      c.add("metadata.plan.valid", "Vizuální plán – obsah", "fail", `nejde přečíst: ${(err as Error).message}`);
    }
  }
  timelineChecks(c, episode, plan, manifest, cfg.timelineToleranceSec, audio?.totalDurationSeconds ?? null);

  return { stage: "video", status: c.status, checkedAt: input.now, subject: full?.renderedAt ?? "none", enforce: cfg.enforce, checks: c.list };
}

/** Shoda počtu a časů scén: scénář × vizuální plán × zvuková osa. */
function timelineChecks(c: Checks, episode: EpisodeScript, plan: EpisodeVisualPlan | null, manifest: AudioManifest | null, tol: number, total: number | null) {
  const script = episode.scenes;
  const planScenes = plan?.segments.filter((s) => s.kind === "scene") ?? null;
  const counts = [`scénář ${script.length}`];
  if (planScenes) counts.push(`vizuální plán ${planScenes.length}`);
  if (manifest) counts.push(`zvuková osa ${manifest.scenes.length}`);
  const countOk = (!planScenes || planScenes.length === script.length) && (!manifest || manifest.scenes.length === script.length);
  c.add("timeline.scenes", "Počet scén = časová osa", countOk ? "pass" : "fail", counts.join(", "));

  const problems: string[] = [];
  let prevEnd = 0;
  for (const s of script) {
    if (s.startTimeSeconds == null || s.durationSeconds == null) {
      problems.push(`scéna ${s.sceneNumber} nemá časování`);
      continue;
    }
    if (s.startTimeSeconds + tol < prevEnd) problems.push(`scéna ${s.sceneNumber} začíná (${sec(s.startTimeSeconds)}) před koncem předchozí (${sec(prevEnd)})`);
    prevEnd = s.startTimeSeconds + s.durationSeconds;
    const seg = planScenes?.find((p) => p.sceneNumber === s.sceneNumber);
    if (planScenes && !seg) problems.push(`scéna ${s.sceneNumber} ve vizuálním plánu chybí`);
    else if (seg && (Math.abs(seg.startTimeSeconds - s.startTimeSeconds) > tol || Math.abs(seg.durationSeconds - s.durationSeconds) > tol)) {
      problems.push(`scéna ${s.sceneNumber}: plán ${sec(seg.startTimeSeconds)}+${sec(seg.durationSeconds)} ≠ scénář ${sec(s.startTimeSeconds)}+${sec(s.durationSeconds)}`);
    }
    const ms = manifest?.scenes.find((m) => m.sceneNumber === s.sceneNumber);
    if (manifest && !ms) problems.push(`scéna ${s.sceneNumber} ve zvukové ose chybí`);
    else if (ms && Math.abs(ms.startTimeSeconds - s.startTimeSeconds) > tol) problems.push(`scéna ${s.sceneNumber}: zvuková osa začíná v ${sec(ms.startTimeSeconds)}, scénář v ${sec(s.startTimeSeconds)}`);
  }
  if (total !== null && prevEnd > total + tol) problems.push(`poslední scéna končí v ${sec(prevEnd)}, zvuk má ${sec(total)}`);
  c.add(
    "timeline.order",
    "Časy scén (scénář × plán × audio)",
    problems.length ? "fail" : "pass",
    problems.length ? `${problems.slice(0, 4).join("; ")}${problems.length > 4 ? ` … (+${problems.length - 4})` : ""}` : `${script.length} scén navazuje, časy sedí (tolerance ${tol} s)`,
  );
}

export interface PackageGateInput {
  episode: EpisodeScript;
  pkg: PublicationPackage | null;
  /** Otisk, který by balíček měl mít pro aktuální stav dílu. */
  currentFingerprint: string;
  outputRoot: string;
  cfg: QualityGateConfig;
  now: string;
}

/** Kontrola před fází „čeká na schválení“: kompletní a aktuální publikační balíček. */
export async function runPackageGate(input: PackageGateInput): Promise<QualityGateResult> {
  const { pkg, outputRoot: root, cfg } = input;
  const c = new Checks();
  if (!pkg) {
    c.add("package.exists", "Publikační balíček", "fail", "balíček neexistuje");
    return { stage: "package", status: "fail", checkedAt: input.now, subject: "none", enforce: cfg.enforce, checks: c.list };
  }
  c.add(
    "package.fingerprint",
    "Balíček odpovídá dílu",
    pkg.fingerprint === input.currentFingerprint ? "pass" : "fail",
    pkg.fingerprint === input.currentFingerprint ? `otisk ${pkg.fingerprint}` : `otisk ${pkg.fingerprint} ≠ aktuální ${input.currentFingerprint} – připrav balíček znovu`,
  );
  const dir = pkg.files.dir;
  const m = cfg.minBytes.metadata;
  for (const [file, label] of [
    ["package.json", "Balíček (package.json)"],
    ["title.txt", "Název"],
    ["description.txt", "Popis"],
    ["tags.txt", "Tagy"],
    ["chapters.txt", "Kapitoly"],
    ["social.md", "Texty pro sítě"],
    ["review.md", "Podklad ke schválení"],
  ] as const) {
    fileCheck(c, `package.${file}`, label, `${dir}/${file}`, root, m);
  }
  fileCheck(c, "package.thumbnail", "Náhledový obrázek", pkg.files.thumbnail, root, cfg.minBytes.image);
  fileCheck(c, "package.video", "Video v balíčku", pkg.files.video, root, cfg.minBytes.video);
  fileCheck(c, "package.subtitles", "Titulky v balíčku", pkg.files.subtitles, root, cfg.minBytes.subtitles, cfg.requireSubtitles ? "fail" : "warn");

  const md = pkg.metadata;
  const metaProblems: string[] = [];
  if (!md.title.trim()) metaProblems.push("prázdný název");
  if (md.title.length > 100) metaProblems.push(`název má ${md.title.length} znaků (YouTube max. 100)`);
  if (!md.description.trim()) metaProblems.push("prázdný popis");
  if (!md.tags.length) metaProblems.push("žádné tagy");
  c.add("package.metadata", "Metadata (název, popis, tagy)", metaProblems.length ? "fail" : "pass", metaProblems.length ? metaProblems.join("; ") : `„${md.title}“, ${md.tags.length} tagů`);

  const ch = pkg.chapters.chapters;
  const videoSec = input.episode.video?.full?.durationSeconds ?? null;
  const chProblems: string[] = [];
  if (!ch.length) chProblems.push("žádné kapitoly");
  else {
    if (ch[0]!.startTimeSeconds !== 0) chProblems.push("první kapitola nezačíná v 0:00");
    for (let i = 1; i < ch.length; i++) if (ch[i]!.startTimeSeconds <= ch[i - 1]!.startTimeSeconds) chProblems.push(`kapitola ${i + 1} nejde po předchozí`);
    if (videoSec !== null && ch.at(-1)!.startTimeSeconds >= videoSec) chProblems.push("poslední kapitola začíná až po konci videa");
  }
  c.add(
    "package.chapters",
    "Kapitoly × časová osa",
    chProblems.length ? "fail" : pkg.chapters.valid ? "pass" : "warn",
    chProblems.length ? chProblems.join("; ") : `${ch.length} kapitol${pkg.chapters.valid ? "" : ` – nesplňují pravidla YouTube: ${pkg.chapters.warnings.join(" ") || "viz review.md"}`}`,
  );

  const clipFiles = pkg.clips.flatMap((cl) => [cl.file, cl.files.vertical].filter((f): f is string => Boolean(f)));
  const badClips = clipFiles.filter((f) => (size(path.join(root, f)) ?? 0) < cfg.minBytes.video / 10);
  c.add(
    "package.clips",
    "Krátké klipy",
    badClips.length ? "fail" : "pass",
    badClips.length ? `${badClips.length} souborů klipů chybí nebo je prázdných (${badClips.slice(0, 2).join(", ")})` : `${pkg.clips.length} klipů${clipFiles.length ? `, ${clipFiles.length} souborů v pořádku` : " (zatím jen plán, soubory se vyříznou příkazem clips)"}`,
  );

  const q = pkg.quality;
  const failed = q.checks.filter((x) => x.status === "fail").map((x) => `${x.label}: ${x.detail}`);
  c.add(
    "package.quality",
    "Kontrola kvality balíčku (krok 5)",
    q.status === "fail" ? "fail" : q.status === "warn" ? "warn" : "pass",
    q.status === "fail" ? failed.join(" · ") : `${q.status.toUpperCase()}${q.liveReady ? "" : " – naostro zatím nepublikovat"}`,
  );
  return { stage: "package", status: c.status, checkedAt: input.now, subject: pkg.fingerprint, enforce: cfg.enforce, checks: c.list };
}

/** Blokuje výsledek další krok? (jen enforce=block a selhaná kontrola) */
export const gateBlocks = (r: QualityGateResult | null | undefined): boolean => Boolean(r && r.enforce === "block" && r.status === "fail");

export function gateFailureMessage(r: QualityGateResult, episodeId: string): string {
  const bad = r.checks.filter((x) => x.status === "fail").map((x) => `${x.label}: ${x.detail}`);
  const what = r.stage === "video" ? "videa" : "publikačního balíčku";
  return `Kontrola kvality ${what} dílu ${episodeId} selhala – ${bad.join(" · ")}. Podrobnosti: OUTPUT_DIR/episodes/${episodeId}/quality-gate.md`;
}

export function formatGateResults(episodeId: string, gates: { video: QualityGateResult | null; package: QualityGateResult | null }): string {
  const icon = { pass: "✅", warn: "⚠️", fail: "❌" } as const;
  const lines = [`# Kontrola kvality – ${episodeId}`, ""];
  for (const [title, r] of [
    ["Před „video hotové“", gates.video],
    ["Před „čeká na schválení“", gates.package],
  ] as const) {
    lines.push(`## ${title}`, "");
    if (!r) {
      lines.push("_Zatím neproběhla._", "");
      continue;
    }
    lines.push(`**${icon[r.status]} ${r.status.toUpperCase()}** · ${r.checkedAt} · režim ${r.enforce}${gateBlocks(r) ? " · **díl nepostoupí**" : ""}`, "");
    for (const ch of r.checks) lines.push(`- ${icon[ch.status]} **${ch.label}** – ${ch.detail}`);
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

export async function writeGateReport(outputRoot: string, episodeId: string, gates: { video: QualityGateResult | null; package: QualityGateResult | null }): Promise<string> {
  const dir = path.join(outputRoot, "episodes", episodeId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "quality-gate.md");
  await writeFile(file, formatGateResults(episodeId, gates), "utf8");
  return file;
}

/**
 * Cílová délka pro kontrolu: operations.json › qualityGate.duration, kontrola tempa (podle formátu), nebo cíl audia.
 * Krátký denní díl má vlastní cíl (45–75 s) – pevný cíl z operations.json platí jen pro hlavní díly.
 */
export function gateTargetSec(cfg: QualityGateConfig, pacingTargetSec: number | null, episode: EpisodeScript): number {
  const fixed = episode.format === "daily_short" ? null : cfg.duration.targetSec;
  return fixed ?? pacingTargetSec ?? episode.audio?.targetDurationSeconds ?? 480;
}
