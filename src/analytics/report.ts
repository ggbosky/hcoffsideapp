import { KIND_LABELS as EVENT_KIND_LABELS, STATUS_LABELS as EVENT_STATUS_LABELS } from "../community-events/engine";
import type { CommunityState } from "../domain";
import { AREA_LABELS, KIND_LABELS, type EpisodeMetrics, type Intervention, type InterventionArea, type RoundMetrics } from "./schema";

/** Souhrnný přehled úspěšnosti: zapojení, volby, délky, časy pipeline, ruční zásahy, komunita. */
export interface AnalyticsReport {
  generatedAt: string;
  totals: {
    episodes: number;
    roundsClosed: number;
    votes: number;
    actions: number;
    points: number;
    avgActionsPerRound: number | null;
    fundedRate: number | null;
    fallbackRate: number | null;
    avgDurationSec: number | null;
    avgDeviationPct: number | null;
    avgPipelineWorkSec: number | null;
    interventions: number;
    communityUsed: number;
  };
  /** Kola podle zapojení (hlasy + interakce). */
  topRounds: { roundId: string; question: string; actions: number; votes: number; points: number; winner: string | null; winnerShare: number | null; outcome: string | null; sourceEpisodeId: string | null }[];
  /** Možnosti s největším zapojením napříč koly (podle počtu hlasů; `share` = podíl na váze, která rozhoduje). */
  topOptions: { roundId: string; question: string; label: string; votes: number; share: number; won: boolean; cost: number }[];
  episodes: (EpisodeMetrics & { removed: boolean })[];
  /** Kde vzniká nejvíc ručních zásahů. */
  interventionsByArea: { area: InterventionArea; label: string; count: number; kinds: Record<string, number>; episodes: string[] }[];
  interventionsByKind: { kind: string; label: string; count: number }[];
  hotspots: { episodeId: string; title: string; interventions: number; failures: number }[];
  community: {
    byStatus: Record<string, number>;
    byKind: Record<string, number>;
    incorporationRate: number | null;
    pollVotes: number;
    topPolls: { id: string; title: string; votes: number; result: string | null; status: string }[];
    /** Průměrná odezva (zapojení v navazujícím kole) dílů s komunitní událostí a bez ní. */
    responseWithCommunity: number | null;
    responseWithout: number | null;
  };
  insights: string[];
}

const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 100) / 100 : null);
const pct = (x: number | null) => (x === null ? "–" : `${Math.round(x * 100)} %`);
const mmss = (sec: number | null) => (sec === null ? "–" : `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, "0")}`);

export function buildAnalyticsReport(x: {
  rounds: readonly RoundMetrics[];
  episodes: readonly EpisodeMetrics[];
  interventions: readonly Intervention[];
  community: CommunityState;
  now: string;
}): AnalyticsReport {
  const rounds = x.rounds.filter((r) => !r.removedAt);
  const closed = rounds.filter((r) => r.status === "closed");
  const episodes = x.episodes.filter((e) => !e.removedAt);
  const funded = closed.filter((r) => r.outcome === "funded").length;

  const topRounds = [...rounds]
    .sort((a, b) => b.actions - a.actions || b.points.total - a.points.total)
    .slice(0, 5)
    .map((r) => ({
      roundId: r.roundId,
      question: r.question,
      actions: r.actions,
      votes: r.votes.total,
      points: r.points.total,
      winner: r.winner?.label ?? null,
      winnerShare: r.winner?.share ?? null,
      outcome: r.outcome,
      sourceEpisodeId: r.sourceEpisodeId,
    }));
  const topOptions = rounds
    .flatMap((r) => r.options.map((o) => ({ roundId: r.roundId, question: r.question, label: o.label, votes: o.votes, share: o.share, won: o.won, cost: o.cost })))
    .filter((o) => o.votes > 0)
    .sort((a, b) => b.votes - a.votes || b.share - a.share)
    .slice(0, 8);

  // Ruční zásahy podle oblasti a druhu.
  const areaMap = new Map<InterventionArea, { count: number; kinds: Record<string, number>; episodes: Set<string> }>();
  const kindMap = new Map<string, number>();
  for (const i of x.interventions) {
    const a = areaMap.get(i.area) ?? { count: 0, kinds: {}, episodes: new Set<string>() };
    a.count++;
    a.kinds[i.kind] = (a.kinds[i.kind] ?? 0) + 1;
    if (i.episodeId) a.episodes.add(i.episodeId);
    areaMap.set(i.area, a);
    kindMap.set(i.kind, (kindMap.get(i.kind) ?? 0) + 1);
  }
  const interventionsByArea = [...areaMap.entries()]
    .map(([area, a]) => ({ area, label: AREA_LABELS[area], count: a.count, kinds: a.kinds, episodes: [...a.episodes].sort() }))
    .sort((a, b) => b.count - a.count);
  const interventionsByKind = [...kindMap.entries()]
    .map(([kind, count]) => ({ kind, label: KIND_LABELS[kind as keyof typeof KIND_LABELS] ?? kind, count }))
    .sort((a, b) => b.count - a.count);
  const hotspots = [...episodes]
    .filter((e) => e.interventions.total > 0 || e.pipeline.failures > 0)
    .sort((a, b) => b.interventions.total - a.interventions.total || b.pipeline.failures - a.pipeline.failures)
    .slice(0, 5)
    .map((e) => ({ episodeId: e.episodeId, title: e.title, interventions: e.interventions.total, failures: e.pipeline.failures }));

  // Komunita.
  const byStatus: Record<string, number> = {};
  const byKind: Record<string, number> = {};
  let pollVotes = 0;
  for (const ev of x.community.events) {
    byStatus[ev.status] = (byStatus[ev.status] ?? 0) + 1;
    byKind[ev.kind] = (byKind[ev.kind] ?? 0) + 1;
    pollVotes += ev.poll?.votes.length ?? 0;
  }
  const topPolls = x.community.events
    .filter((e) => e.poll)
    .map((e) => ({ id: e.id, title: e.title, votes: e.poll!.votes.length, result: e.result?.label ?? null, status: e.status }))
    .sort((a, b) => b.votes - a.votes)
    .slice(0, 5);
  const withEvents = episodes.filter((e) => e.community.events > 0);
  const incorporated = withEvents.reduce((s, e) => s + e.community.incorporated, 0);
  const totalEvents = withEvents.reduce((s, e) => s + e.community.events, 0);
  const responses = (list: EpisodeMetrics[]) => avg(list.filter((e) => e.response.closed && e.response.actions !== null).map((e) => e.response.actions!));
  const responseWithCommunity = responses(withEvents);
  const responseWithout = responses(episodes.filter((e) => e.community.events === 0));

  const totals = {
    episodes: episodes.length,
    roundsClosed: closed.length,
    votes: rounds.reduce((s, r) => s + r.votes.total, 0),
    actions: rounds.reduce((s, r) => s + r.actions, 0),
    points: Math.round(rounds.reduce((s, r) => s + r.points.total, 0) * 100) / 100,
    avgActionsPerRound: avg(closed.map((r) => r.actions)), // běžící kolo by průměr zkreslilo
    fundedRate: closed.length ? funded / closed.length : null,
    fallbackRate: closed.length ? (closed.length - funded) / closed.length : null,
    avgDurationSec: avg(episodes.filter((e) => e.durationSource !== "estimate" && e.durationSec !== null).map((e) => e.durationSec!)),
    avgDeviationPct: avg(episodes.filter((e) => e.durationSource !== "estimate" && e.lengthDeviationPct !== null).map((e) => e.lengthDeviationPct!)),
    avgPipelineWorkSec: avg(episodes.filter((e) => e.pipeline.workSec > 0).map((e) => e.pipeline.workSec)),
    interventions: x.interventions.length,
    communityUsed: byStatus.used ?? 0,
  };

  // Srozumitelné závěry.
  const insights: string[] = [];
  const best = topRounds[0];
  if (best && best.actions > 0) {
    insights.push(`Nejvíc zapojení přineslo hlasování „${best.question}“ (${best.actions} akcí${best.winner ? `, vyhrálo „${best.winner}“ s ${pct(best.winnerShare)}` : ""}).`);
  }
  // Náskok má smysl jen u kol, kde se opravdu hlasovalo (bez hlasů rozhodlo výchozí pravidlo).
  const decided = closed.filter((r) => r.margin !== null && r.votes.total > 0);
  const clear = [...decided].sort((a, b) => b.margin! - a.margin!)[0];
  const tight = [...decided].sort((a, b) => a.margin! - b.margin!)[0];
  if (tight && clear && tight !== clear) {
    insights.push(`Nejtěsnější rozhodnutí: „${tight.question}“ (náskok ${pct(tight.margin)}); nejjasnější: „${clear.question}“ (${pct(clear.margin)}). Vyrovnaná dilemata drží napětí.`);
  }
  if (totals.fundedRate !== null) {
    insights.push(`Volby splněné z kasy: ${pct(totals.fundedRate)}, nouzové řešení: ${pct(totals.fallbackRate)}${(totals.fallbackRate ?? 0) > 0.6 ? " – ceny voleb jsou na kasu možná moc vysoko." : (totals.fundedRate ?? 0) > 0.9 && closed.length >= 3 ? " – ceny jsou možná moc nízko, chybí napětí." : "."}`);
  }
  const topArea = interventionsByArea[0];
  if (topArea) {
    const k = Object.entries(topArea.kinds).sort((a, b) => b[1] - a[1])[0]!;
    insights.push(`Nejvíc ručních zásahů vzniká v oblasti ${topArea.label} (${topArea.count}×, nejčastěji ${KIND_LABELS[k[0] as keyof typeof KIND_LABELS] ?? k[0]}).`);
  } else if (episodes.length) {
    insights.push("Zatím žádné ruční zásahy – pipeline běží sama.");
  }
  if (totals.avgDurationSec !== null && episodes[0]) {
    insights.push(`Průměrná délka dílu ${mmss(totals.avgDurationSec)} proti cíli ${mmss(episodes[0].targetSec)} (${totals.avgDeviationPct !== null && totals.avgDeviationPct > 0 ? "+" : ""}${totals.avgDeviationPct ?? 0} %).`);
  }
  if (responseWithCommunity !== null && responseWithout !== null && responseWithout > 0) {
    const diff = Math.round(((responseWithCommunity - responseWithout) / responseWithout) * 100);
    insights.push(`Díly s komunitní událostí měly v navazujícím hlasování v průměru ${diff >= 0 ? "o " + diff + " % víc" : "o " + -diff + " % míň"} zapojení (${responseWithCommunity} vs. ${responseWithout} akcí).`);
  }
  if (totalEvents > 0 && incorporated < totalEvents) {
    insights.push(`Komunitní události zapracované do scénáře: ${incorporated} z ${totalEvents} – chybějící najdeš v QA varováních dílu.`);
  }

  return {
    generatedAt: x.now,
    totals,
    topRounds,
    topOptions,
    episodes: x.episodes.map((e) => ({ ...e, removed: Boolean(e.removedAt) })).sort((a, b) => a.episodeNumber - b.episodeNumber),
    interventionsByArea,
    interventionsByKind,
    hotspots,
    community: { byStatus, byKind, incorporationRate: totalEvents ? incorporated / totalEvents : null, pollVotes, topPolls, responseWithCommunity, responseWithout },
    insights,
  };
}

export function formatAnalyticsReport(r: AnalyticsReport): string {
  const t = r.totals;
  const out: string[] = [
    "# Analytika seriálu",
    "",
    `_Vygenerováno ${r.generatedAt}_`,
    "",
    "## Shrnutí",
    "",
    ...r.insights.map((i) => `- ${i}`),
    "",
    "| Ukazatel | Hodnota |",
    "|---|---|",
    `| Díly | ${t.episodes} |`,
    `| Uzavřená kola | ${t.roundsClosed} |`,
    `| Hlasy celkem (aplikace + sítě) | ${t.votes} |`,
    `| Zapojení (hlasy + interakce) | ${t.actions}${t.avgActionsPerRound !== null ? ` (Ø ${t.avgActionsPerRound} na kolo)` : ""} |`,
    `| Body do kasy z kol | ${t.points} |`,
    `| Splněno z kasy / nouzově | ${pct(t.fundedRate)} / ${pct(t.fallbackRate)} |`,
    `| Ø délka dílu | ${mmss(t.avgDurationSec)}${t.avgDeviationPct !== null ? ` (${t.avgDeviationPct > 0 ? "+" : ""}${t.avgDeviationPct} % od cíle)` : ""} |`,
    `| Ø čas práce pipeline | ${t.avgPipelineWorkSec !== null ? `${t.avgPipelineWorkSec} s` : "–"} |`,
    `| Ruční zásahy | ${t.interventions} |`,
    `| Komunitní události v dílech | ${t.communityUsed} |`,
    "",
    "## Volby s největším zapojením",
    "",
    "| Kolo | Otázka | Zapojení | Hlasy | Body | Vítěz | Výsledek |",
    "|---|---|---|---|---|---|---|",
    ...r.topRounds.map((x) => `| ${x.roundId} | ${x.question} | ${x.actions} | ${x.votes} | ${x.points} | ${x.winner ? `${x.winner} (${pct(x.winnerShare)})` : "běží"} | ${x.outcome === "funded" ? "splněno" : x.outcome === "fallback" ? "nouzově" : "–"} |`),
    "",
    "## Nejsilnější možnosti",
    "",
    "| Možnost | Otázka | Hlasy | Podíl | Cena | Vyhrála |",
    "|---|---|---|---|---|---|",
    ...r.topOptions.map((o) => `| ${o.label} | ${o.question} | ${o.votes} | ${pct(o.share)} | ${o.cost} | ${o.won ? "ano" : "ne"} |`),
    "",
    "## Díly",
    "",
    "| Díl | Název | Výsledek | Délka | Odchylka | Pipeline | Chyby | Zásahy | Náklady | Komunita | Odezva |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...r.episodes.map(
      (e) =>
        `| ${e.episodeId}${e.removed ? " (vráceno)" : ""} | ${e.title} | ${e.outcome === "funded" ? "splněno" : "nouzově"} | ${mmss(e.durationSec)}${e.durationSource === "estimate" ? " (odhad)" : ""} | ${e.lengthDeviationPct ?? "–"} % | ${e.pipeline.workSec} s (${e.pipeline.stage}) | ${e.pipeline.failures} | ${e.interventions.total} | ${e.cost.total.toFixed(2)} | ${e.community.incorporated}/${e.community.events} | ${e.response.actions ?? "–"}${e.response.closed ? "" : " (běží)"} |`,
    ),
    "",
    "## Kde vzniká nejvíc ručních zásahů",
    "",
  ];
  if (r.interventionsByArea.length === 0) out.push("Žádné ruční zásahy.", "");
  else {
    out.push("| Oblast | Počet | Druhy | Díly |", "|---|---|---|---|");
    for (const a of r.interventionsByArea) {
      out.push(`| ${a.label} | ${a.count} | ${Object.entries(a.kinds).map(([k, n]) => `${KIND_LABELS[k as keyof typeof KIND_LABELS] ?? k} ${n}×`).join(", ")} | ${a.episodes.join(", ") || "–"} |`);
    }
    out.push("");
    if (r.hotspots.length) out.push(`Nejvíc práce daly díly: ${r.hotspots.map((h) => `${h.episodeId} (${h.interventions} zásahů, ${h.failures} chyb)`).join(", ")}.`, "");
  }
  out.push("## Komunita", "");
  out.push(`Stav událostí: ${Object.entries(r.community.byStatus).map(([s, n]) => `${EVENT_STATUS_LABELS[s as keyof typeof EVENT_STATUS_LABELS] ?? s} ${n}`).join(", ") || "žádné"}.`);
  out.push(`Druhy: ${Object.entries(r.community.byKind).map(([k, n]) => `${EVENT_KIND_LABELS[k as keyof typeof EVENT_KIND_LABELS] ?? k} ${n}`).join(", ") || "–"}. Hlasů v hlasováních o detailech: ${r.community.pollVotes}.`);
  if (r.community.incorporationRate !== null) out.push(`Zapracováno do scénáře: ${pct(r.community.incorporationRate)}.`);
  if (r.community.topPolls.length) {
    out.push("", "| Hlasování | Hlasy | Výsledek | Stav |", "|---|---|---|---|");
    for (const p of r.community.topPolls) out.push(`| ${p.title} | ${p.votes} | ${p.result ?? "–"} | ${EVENT_STATUS_LABELS[p.status as keyof typeof EVENT_STATUS_LABELS] ?? p.status} |`);
  }
  out.push("");
  return out.join("\n");
}
