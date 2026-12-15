import type { AudioManifest } from "../audio/manifest";
import type { ClipsManifest } from "../clips/types";
import type { EpisodeScript, LedgerEntry, Milestone, PipelineRun, PipelineStep, VotingRound, WorldState } from "../domain";
import type { PacingReport } from "../pacing";
import { tallyVotes } from "../voting/tally";
import type { CostsConfig } from "./config";

/*
 * Přehled dílu (krok 6): náklady (odhad × skutečnost), časy kroků pipeline,
 * historie hlasování a milníků, tempo a klipy. Čistá funkce nad daty – soubory čte volající.
 */

export type CostItem = "claude" | "tts" | "images" | "render";

export interface CostAmount {
  /** Množství v jednotkách (tokeny, znaky, obrázky, sekundy renderu). */
  quantity: number;
  /** null = cena pro poskytovatele/model není v ceníku. */
  cost: number | null;
}

export interface CostLine {
  item: CostItem;
  label: string;
  unit: string;
  provider: string;
  estimated: CostAmount;
  /** null = krok ještě neproběhl. */
  actual: CostAmount | null;
  note: string;
}

export interface StepTiming {
  step: PipelineStep;
  status: "running" | "done" | "failed" | "pending";
  attempts: number;
  /** Součet trvání všech dokončených pokusů (s). */
  totalSec: number;
  /** Trvání posledního dokončeného pokusu (s). */
  lastSec: number | null;
  startedAt: string | null;
  finishedAt: string | null;
  note: string | null;
}

export interface RoundSummary {
  id: string;
  role: "basis" | "next";
  status: VotingRound["status"];
  question: string;
  openedAt: string;
  closesAt: string;
  /** Hlasy z aplikace (jednotlivci). */
  directVotes: number;
  /** Souhrnné hlasy z externích zdrojů. */
  externalVotes: number;
  tally: { optionId: string; label: string; votes: number; weight: number }[];
  points: number;
  pointsByType: Record<string, number>;
  external: { source: string; label: string; votes: number; interactions: Record<string, number>; points: number; batches: number; updatedAt: string }[];
  result: { winnerOptionId: string; winnerLabel: string; method: string; outcome: string; cost: number; spent: number; shortfall: number; decidedAt: string } | null;
}

export interface EpisodeReport {
  version: 1;
  episodeId: string;
  episodeNumber: number;
  title: string;
  generatedAt: string;
  currency: string;
  costs: { lines: CostLine[]; estimatedTotal: number; actualTotal: number; complete: boolean };
  steps: StepTiming[];
  /** Čistý čas práce kroků (součet trvání) a čas od prvního startu po poslední dokončení. */
  timing: { workSec: number; wallSec: number | null };
  voting: RoundSummary[];
  treasury: {
    balance: number;
    currency: string;
    totalRaised: number;
    entries: LedgerEntry[];
    milestonesReached: Pick<Milestone, "id" | "title" | "threshold" | "unlockedBy">[];
    nextMilestone: (Pick<Milestone, "id" | "title" | "threshold"> & { missing: number }) | null;
  };
  pacing: {
    status: PacingReport["status"];
    score: number;
    measured: boolean;
    totalSec: number;
    targetSec: number;
    scenes: number;
    shots: number;
    changesPerMinute: number;
    issues: { severity: string; code: string; message: string }[];
  } | null;
  clips: { id: string; kind: string; title: string; startTimeSeconds: number; durationSeconds: number; file: string | null; vertical: string | null }[];
  publication: { status: string; publisher: string | null; dryRun: boolean | null; url: string | null; at: string | null };
  warnings: string[];
}

export interface EpisodeReportInput {
  episode: EpisodeScript;
  world: WorldState;
  run: PipelineRun | null;
  rounds: VotingRound[];
  costs: CostsConfig;
  /** Model pro odhad (CLAUDE_MODEL), když díl vznikl ze šablony nebo bez údajů o spotřebě. */
  claudeModel: string;
  /** Poskytovatel TTS pro odhad (elevenlabs | mock). */
  ttsProvider: string;
  /** Video sekund pro odhad renderu (cíl délky dílu). */
  targetSec: number;
  audioManifest: AudioManifest | null;
  pacing: PacingReport | null;
  clips: ClipsManifest | null;
  now: string;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Cena modelu: přesná shoda, jinak nejdelší prefix (claude-opus-5-5-xyz → claude-opus-5-5). */
export function claudePrice(costs: CostsConfig, model: string | null): CostsConfig["claude"]["prices"][string] | null {
  if (!model) return null;
  if (costs.claude.prices[model]) return costs.claude.prices[model]!;
  const key = Object.keys(costs.claude.prices)
    .filter((k) => model.startsWith(k))
    .sort((a, b) => b.length - a.length)[0];
  return key ? costs.claude.prices[key]! : null;
}

export const tokenCost = (price: ReturnType<typeof claudePrice>, input: number, output: number) =>
  price ? round4((input * price.inputPerMTok + output * price.outputPerMTok) / 1_000_000) : null;

const ttsCost = (costs: CostsConfig, provider: string, chars: number) => {
  const p = costs.tts[provider];
  return p ? round4((chars / 1000) * p.perThousandChars) : null;
};

/** Znaky, které TTS namluví (repliky + vypravěč), odhad ze scénáře. */
export function scriptChars(episode: EpisodeScript, narration: string[] = []): number {
  let n = narration.reduce((s, t) => s + t.length, 0);
  for (const sc of episode.scenes) for (const sh of sc.shots) for (const l of sh.dialogue) n += l.text.replace(/\([^)]*\)|\[[^\]]*\]/g, "").trim().length;
  return n;
}

function costLines(input: EpisodeReportInput, narration: string[]): { lines: CostLine[]; warnings: string[] } {
  const { episode, costs } = input;
  const warnings: string[] = [];
  const lines: CostLine[] = [];

  // Scénář (Claude)
  const gb = episode.generatedBy;
  const estModel = gb.mode === "claude" && gb.model ? gb.model : input.claudeModel;
  const estPrice = claudePrice(costs, estModel);
  if (!estPrice) warnings.push(`Ceník neobsahuje model ${estModel} (config/production.json › costs.claude.prices).`);
  const est = costs.claude.estimate;
  let claudeActual: CostAmount | null;
  let claudeNote: string;
  if (gb.mode === "template") {
    claudeActual = { quantity: 0, cost: 0 };
    claudeNote = "Scénář ze šablony – bez volání API (odhad = cena při generování modelem).";
  } else if (gb.usage) {
    claudeActual = { quantity: gb.usage.inputTokens + gb.usage.outputTokens, cost: tokenCost(claudePrice(costs, gb.model), gb.usage.inputTokens, gb.usage.outputTokens) };
    claudeNote = `${gb.model ?? "?"}: ${gb.usage.inputTokens} vstupních + ${gb.usage.outputTokens} výstupních tokenů.`;
  } else {
    claudeActual = null;
    claudeNote = "Spotřeba tokenů nebyla zaznamenána.";
  }
  lines.push({
    item: "claude",
    label: "Scénář (Claude)",
    unit: "tokeny",
    provider: gb.mode === "claude" ? (gb.model ?? "claude") : `šablona (odhad pro ${estModel})`,
    estimated: { quantity: est.inputTokens + est.outputTokens, cost: tokenCost(estPrice, est.inputTokens, est.outputTokens) },
    actual: claudeActual,
    note: claudeNote,
  });

  // Hlas (TTS)
  const chars = scriptChars(episode, narration);
  const m = input.audioManifest;
  const ttsProvider = m?.provider ?? input.ttsProvider;
  if (!costs.tts[ttsProvider]) warnings.push(`Ceník neobsahuje TTS poskytovatele ${ttsProvider}.`);
  let ttsActual: CostAmount | null = null;
  let ttsNote = "Audio zatím nevzniklo.";
  if (m) {
    const cues = [...m.tracks.dialogue, ...m.tracks.narration];
    const fresh = cues.filter((c) => !c.cached);
    const freshChars = fresh.reduce((s, c) => s + c.text.length, 0);
    ttsActual = { quantity: freshChars, cost: ttsCost(costs, m.provider, freshChars) };
    ttsNote = `${fresh.length} nově namluvených klipů z ${cues.length} (zbytek z cache)${m.silent ? ", tiché zástupné klipy" : ""}.`;
  }
  lines.push({
    item: "tts",
    label: "Hlas (TTS)",
    unit: "znaky",
    provider: ttsProvider,
    estimated: { quantity: chars, cost: ttsCost(costs, ttsProvider, chars) },
    actual: ttsActual,
    note: ttsNote,
  });

  // Obrázky
  const v = episode.video;
  const generated = v?.assets.generated ?? 0;
  lines.push({
    item: "images",
    label: "Obrázky (generátor)",
    unit: "obrázky",
    provider: generated ? "generátor" : "knihovna",
    estimated: { quantity: v ? generated + v.assets.placeholder : 0, cost: round4((v ? generated + v.assets.placeholder : 0) * costs.images.perImage) },
    actual: v ? { quantity: generated, cost: round4(generated * costs.images.perImage) } : null,
    note: v ? `${v.assets.library} z knihovny, ${generated} vygenerováno, ${v.assets.builtin ?? 0} vestavěná kresba (zdarma).` : "Vizuální plán zatím nevznikl.",
  });

  // Render
  const estRenderSec = input.targetSec * costs.render.estimateSecPerVideoSec;
  const renders = [v?.full, v?.preview].filter((r): r is NonNullable<typeof r> => Boolean(r));
  const renderSec = renders.reduce((s, r) => s + r.elapsedSeconds, 0);
  lines.push({
    item: "render",
    label: "Render videa",
    unit: "s renderu",
    provider: v?.full?.renderer ?? "ffmpeg",
    estimated: { quantity: round2(estRenderSec), cost: round4((estRenderSec / 60) * costs.render.perMinute) },
    actual: renders.length ? { quantity: round2(renderSec), cost: round4((renderSec / 60) * costs.render.perMinute) } : null,
    note: renders.length
      ? renders.map((r) => `${r === v?.full ? "celé video" : "náhled"} ${r.width}×${r.height}, ${r.durationSeconds.toFixed(0)} s videa za ${r.elapsedSeconds.toFixed(1)} s`).join("; ")
      : "Video zatím nevzniklo.",
  });
  return { lines, warnings };
}

/** Časy kroků z historie běhu: páry started → done/failed. */
export function stepTimings(run: PipelineRun | null): { steps: StepTiming[]; workSec: number; wallSec: number | null } {
  const order: PipelineStep[] = ["close_voting", "script", "audio", "video", "package", "approval", "publish"];
  const open = new Map<PipelineStep, number>();
  const totals = new Map<PipelineStep, { total: number; last: number | null }>();
  let first: number | null = null;
  let last: number | null = null;
  for (const e of run?.history ?? []) {
    if (!e.step) continue;
    const t = Date.parse(e.at);
    if (e.event === "started") {
      open.set(e.step, t);
      first = first === null ? t : Math.min(first, t);
    } else if (e.event === "done" || e.event === "failed" || e.event === "approved" || e.event === "published") {
      const start = open.get(e.step);
      const agg = totals.get(e.step) ?? { total: 0, last: null };
      if (start !== undefined) {
        const d = Math.max(0, (t - start) / 1000);
        agg.total += d;
        agg.last = d;
        open.delete(e.step);
      }
      totals.set(e.step, agg);
      last = last === null ? t : Math.max(last, t);
    }
  }
  const steps = order.map((step): StepTiming => {
    const s = run?.steps[step];
    const agg = totals.get(step);
    // Schválení je rozhodnutí člověka (run.approval), ne běžící krok.
    const approval = step === "approval" ? run?.approval : null;
    return {
      step,
      status: approval ? (approval.status === "approved" ? "done" : "failed") : (s?.status ?? "pending"),
      attempts: s?.attempts ?? 0,
      totalSec: round2(agg?.total ?? 0),
      lastSec: agg?.last !== null && agg?.last !== undefined ? round2(agg.last) : null,
      startedAt: s?.startedAt ?? null,
      finishedAt: s?.finishedAt ?? approval?.at ?? null,
      note: s?.note ?? (approval ? `${approval.status === "approved" ? "schválil" : "zamítl"} ${approval.by}${approval.note ? `: ${approval.note}` : ""}` : null),
    };
  });
  const workSec = round2(steps.reduce((sum, s) => sum + s.totalSec, 0));
  return { steps, workSec, wallSec: first !== null && last !== null ? round2(Math.max(0, (last - first) / 1000)) : null };
}

export function roundSummary(round: VotingRound, role: RoundSummary["role"]): RoundSummary {
  const tally = tallyVotes(round);
  const external = (round.external ?? []).map((s) => ({
    source: s.source,
    label: s.label,
    votes: Object.values(s.votes).reduce((a, b) => a + b, 0),
    interactions: s.interactions,
    points: s.points,
    batches: s.batches.length,
    updatedAt: s.updatedAt,
  }));
  const pointsByType: Record<string, number> = {};
  for (const c of round.contributions) pointsByType[c.type] = (pointsByType[c.type] ?? 0) + c.points;
  const r = round.result;
  const label = (id: string) => round.options.find((o) => o.id === id)?.label ?? id;
  return {
    id: round.id,
    role,
    status: round.status,
    question: round.question,
    openedAt: round.openedAt,
    closesAt: round.closesAt,
    directVotes: round.votes.length,
    externalVotes: external.reduce((s, e) => s + e.votes, 0),
    tally: tally.map((t) => ({ ...t, label: label(t.optionId) })),
    points: round2(round.contributions.reduce((s, c) => s + c.points, 0)),
    pointsByType: Object.fromEntries(Object.entries(pointsByType).map(([k, v]) => [k, round2(v)])),
    external,
    result: r
      ? { winnerOptionId: r.winnerOptionId, winnerLabel: label(r.winnerOptionId), method: r.method, outcome: r.outcome, cost: r.cost, spent: r.spent, shortfall: r.shortfall, decidedAt: r.decidedAt }
      : null,
  };
}

export function buildEpisodeReport(input: EpisodeReportInput, narration: string[] = []): EpisodeReport {
  const { episode, world, run } = input;
  const { lines, warnings } = costLines(input, narration);
  const sum = (pick: (l: CostLine) => number | null | undefined) => round4(lines.reduce((s, l) => s + (pick(l) ?? 0), 0));
  const { steps, workSec, wallSec } = stepTimings(run);

  const roundIds = new Set<string>();
  const voting: RoundSummary[] = [];
  const basis = input.rounds.find((r) => r.id === episode.basedOn.roundId);
  if (basis) {
    voting.push(roundSummary(basis, "basis"));
    roundIds.add(basis.id);
  } else warnings.push(`Kolo ${episode.basedOn.roundId} nebylo nalezeno.`);
  const next = episode.nextRoundId ? input.rounds.find((r) => r.id === episode.nextRoundId) : null;
  if (next) {
    voting.push(roundSummary(next, "next"));
    roundIds.add(next.id);
  }

  const n = episode.episodeNumber;
  const entries = world.treasury.ledger.filter((e) => e.episode === n || (e.refId !== null && roundIds.has(e.refId)));
  const upcoming = world.milestones.filter((m) => !m.reached && m.threshold !== null).sort((a, b) => a.threshold! - b.threshold!)[0] ?? null;

  const p = input.pacing;
  const pub = run?.publication ?? null;
  return {
    version: 1,
    episodeId: episode.id,
    episodeNumber: n,
    title: episode.title,
    generatedAt: input.now,
    currency: input.costs.currency,
    costs: {
      lines,
      estimatedTotal: sum((l) => l.estimated.cost),
      actualTotal: sum((l) => l.actual?.cost),
      complete: lines.every((l) => l.actual !== null && l.actual.cost !== null),
    },
    steps,
    timing: { workSec, wallSec },
    voting,
    treasury: {
      balance: world.treasury.balance,
      currency: world.treasury.currency,
      totalRaised: world.treasury.totalRaised,
      entries,
      milestonesReached: world.milestones.filter((m) => m.reached && m.reachedAtEpisode === n).map(({ id, title, threshold, unlockedBy }) => ({ id, title, threshold, unlockedBy })),
      nextMilestone: upcoming ? { id: upcoming.id, title: upcoming.title, threshold: upcoming.threshold, missing: Math.max(0, upcoming.threshold! - world.treasury.totalRaised) } : null,
    },
    pacing: p
      ? {
          status: p.status,
          score: p.score,
          measured: p.measured,
          totalSec: p.stats.totalSec,
          targetSec: p.stats.targetSec,
          scenes: p.stats.scenes,
          shots: p.stats.shots,
          changesPerMinute: p.stats.changesPerMinute,
          issues: p.issues.filter((i) => i.severity !== "info").slice(0, 12).map((i) => ({ severity: i.severity, code: i.code, message: i.message })),
        }
      : null,
    clips: (input.clips?.clips ?? []).map((c) => ({
      id: c.id,
      kind: c.kind,
      title: c.title,
      startTimeSeconds: c.startTimeSeconds,
      durationSeconds: c.durationSeconds,
      file: c.file,
      vertical: c.files.vertical,
    })),
    publication: {
      status: pub ? (pub.dryRun ? "dry-run" : "published") : run?.approval?.status === "approved" ? "approved" : "unpublished",
      publisher: pub?.publisher ?? null,
      dryRun: pub?.dryRun ?? null,
      url: pub?.url ?? null,
      at: pub?.at ?? null,
    },
    warnings,
  };
}

const STEP_LABEL: Record<PipelineStep, string> = {
  close_voting: "Uzavření hlasování",
  script: "Scénář",
  audio: "Audio",
  video: "Video",
  package: "Balíček",
  approval: "Schválení",
  publish: "Publikace",
};
const STATUS_LABEL: Record<StepTiming["status"], string> = { done: "hotovo", failed: "selhalo", running: "běží", pending: "čeká" };
const money = (n: number | null, cur: string) => (n === null ? "?" : `${n.toFixed(n !== 0 && Math.abs(n) < 0.1 ? 4 : 2)} ${cur}`);
const secs = (s: number | null) => (s === null ? "–" : s >= 90 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${s.toFixed(1)} s`);
const mmss = (s: number) => {
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
};

/** Markdown verze reportu (episodes/<id>/report.md, GITHUB_STEP_SUMMARY). */
export function formatEpisodeReport(r: EpisodeReport): string {
  const out: string[] = [];
  out.push(`# Přehled dílu ${r.episodeNumber}: ${r.title}`, "", `_Vygenerováno ${r.generatedAt}_`, "");
  out.push("## Náklady", "", "| Položka | Poskytovatel | Odhad | Skutečnost | Poznámka |", "|---|---|---|---|---|");
  for (const l of r.costs.lines) {
    const est = `${l.estimated.quantity.toLocaleString("cs-CZ")} ${l.unit} · ${money(l.estimated.cost, r.currency)}`;
    const act = l.actual ? `${l.actual.quantity.toLocaleString("cs-CZ")} ${l.unit} · ${money(l.actual.cost, r.currency)}` : "–";
    out.push(`| ${l.label} | ${l.provider} | ${est} | ${act} | ${l.note.replace(/\|/g, "/")} |`);
  }
  out.push(`| **Celkem** | | **${money(r.costs.estimatedTotal, r.currency)}** | **${money(r.costs.actualTotal, r.currency)}**${r.costs.complete ? "" : " (neúplné)"} | |`, "");

  out.push("## Časy kroků", "", "| Krok | Stav | Pokusy | Čas celkem | Poslední běh |", "|---|---|---|---|---|");
  for (const s of r.steps) out.push(`| ${STEP_LABEL[s.step]} | ${STATUS_LABEL[s.status]} | ${s.attempts} | ${secs(s.totalSec)} | ${secs(s.lastSec)} |`);
  out.push("", `Čistý čas práce: **${secs(r.timing.workSec)}**${r.timing.wallSec !== null ? ` · od prvního startu po poslední krok: ${secs(r.timing.wallSec)}` : ""}`, "");

  if (r.pacing) {
    const p = r.pacing;
    out.push(
      "## Tempo a délka",
      "",
      `Stav **${p.status}**, skóre ${p.score}/100 · ${p.measured ? "změřeno z audia" : "odhad z textu"} ${mmss(p.totalSec)} / cíl ${mmss(p.targetSec)} · ${p.scenes} scén, ${p.shots} záběrů, ${p.changesPerMinute} změn obrazu/min`,
      "",
    );
    for (const i of p.issues) out.push(`- **${i.severity}** \`${i.code}\` – ${i.message}`);
    if (p.issues.length) out.push("");
  }

  if (r.clips.length) {
    out.push("## Klipy", "", "| Klip | Typ | Začátek | Délka | Název |", "|---|---|---|---|---|");
    for (const c of r.clips) out.push(`| ${c.id} | ${c.kind} | ${mmss(c.startTimeSeconds)} | ${c.durationSeconds.toFixed(0)} s | ${c.title.replace(/\|/g, "/")} |`);
    out.push("");
  }

  out.push("## Hlasování");
  for (const v of r.voting) {
    out.push("", `### ${v.role === "basis" ? "Kolo, ze kterého díl vznikl" : "Navazující kolo"}: ${v.id} (${v.status === "open" ? "otevřené" : "uzavřené"})`, "", `> ${v.question}`, "");
    out.push("| Možnost | Hlasy | Váha |", "|---|---|---|");
    for (const t of v.tally) out.push(`| ${t.optionId} – ${t.label.replace(/\|/g, "/")}${v.result?.winnerOptionId === t.optionId ? " ✅" : ""} | ${t.votes} | ${t.weight} |`);
    out.push("", `Hlasy z aplikace: ${v.directVotes}, z externích zdrojů: ${v.externalVotes} · body do kasy: ${v.points}`);
    const types = Object.entries(v.pointsByType);
    if (types.length) out.push(`Body podle typu: ${types.map(([k, n]) => `${k} ${n}`).join(", ")}`);
    if (v.external.length) {
      out.push("", "| Zdroj | Hlasy | Interakce | Body | Dávky |", "|---|---|---|---|---|");
      for (const e of v.external) {
        const inter = Object.entries(e.interactions).map(([k, n]) => `${k} ${n}`).join(", ") || "–";
        out.push(`| ${e.label} | ${e.votes} | ${inter} | ${e.points} | ${e.batches} |`);
      }
    }
    if (v.result) out.push("", `Výsledek: **${v.result.winnerLabel}** (${v.result.method}, ${v.result.outcome === "funded" ? "splněno" : `nouzové řešení, chybělo ${v.result.shortfall}`}), utraceno ${v.result.spent}.`);
  }
  out.push("", "## Kasa a milníky", "", `Zůstatek: **${r.treasury.balance} ${r.treasury.currency}** · celkem vybráno ${r.treasury.totalRaised}`);
  if (r.treasury.milestonesReached.length) out.push(`Milníky dosažené v dílu: ${r.treasury.milestonesReached.map((m) => m.title).join(", ")}`);
  if (r.treasury.nextMilestone) out.push(`Další milník: ${r.treasury.nextMilestone.title} (chybí ${r.treasury.nextMilestone.missing})`);
  if (r.treasury.entries.length) {
    out.push("", "| Čas | Druh | Změna | Zůstatek | Důvod |", "|---|---|---|---|---|");
    for (const e of r.treasury.entries.slice(-20)) out.push(`| ${e.at.slice(0, 16).replace("T", " ")} | ${e.kind} | ${e.delta > 0 ? "+" : ""}${e.delta} | ${e.balanceAfter} | ${e.reason.replace(/\|/g, "/")} |`);
  }
  const PUB: Record<string, string> = { "dry-run": "Dry-run – balíček připraven, nic nenahráno", published: "Zveřejněno", approved: "Schváleno, čeká na publikaci", unpublished: "Nezveřejněno" };
  const pubPlatform = r.publication.publisher && r.publication.publisher !== "dry-run" ? ` (${r.publication.publisher})` : "";
  out.push("", "## Publikace", "", `${PUB[r.publication.status] ?? r.publication.status}${pubPlatform}${r.publication.url ? ` – ${r.publication.url}` : ""}${r.publication.at ? ` · ${r.publication.at.slice(0, 16).replace("T", " ")}` : ""}`);
  if (r.warnings.length) out.push("", "## Upozornění", "", ...r.warnings.map((w) => `- ${w}`));
  return `${out.join("\n")}\n`;
}
