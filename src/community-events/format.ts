import type { CommunityEvent } from "../domain";
import type { CommunityBrief } from "./brief";
import { KIND_LABELS, metricLabel, STATUS_LABELS } from "./engine";

const ICONS: Record<CommunityEvent["kind"], string> = { challenge: "🎯", detail_vote: "🗳", special_match: "🏒", milestone: "🏆", idea: "💡" };

/** Přehled komunitních událostí pro CLI / GitHub Summary. */
export function formatCommunityList(events: readonly CommunityEvent[], next: readonly CommunityBrief[], nextEpisode: number): string {
  const out: string[] = [];
  if (events.length === 0) out.push("Zatím žádné komunitní události. Založ: npm run cli -- community poll|challenge|match|milestone|idea …");
  for (const ev of events) {
    out.push(`${ICONS[ev.kind]} ${ev.id} · ${KIND_LABELS[ev.kind]} · ${STATUS_LABELS[ev.status]}${ev.usedInEpisode ? ` (díl ${ev.usedInEpisode})` : ""} · priorita ${ev.priority}`);
    out.push(`   ${ev.title}${ev.description ? ` – ${ev.description}` : ""}`);
    if (ev.source.type === "viewer") out.push(`   navrhl(a): ${ev.source.by}${ev.source.platform ? ` (${ev.source.platform})` : ""}`);
    if (ev.poll) {
      const total = ev.poll.votes.length;
      out.push(`   ${ev.poll.question} – ${total} hlasů, do ${ev.poll.closesAt}${ev.poll.allowSuggestions ? " · návrhy diváků povoleny" : ""}`);
      for (const o of ev.poll.options) {
        const share = total ? Math.round((o.votes / total) * 100) : 0;
        out.push(`     ${o.id}  ${"█".repeat(Math.round(share / 5)).padEnd(20, "░")} ${String(o.votes).padStart(3)} (${share} %)  ${o.label}${o.suggestedBy ? ` – návrh ${o.suggestedBy}` : ""}`);
      }
    }
    if (ev.challenge) {
      const c = ev.challenge;
      const p = Math.min(100, Math.round((c.progress / c.target) * 100));
      out.push(`   výzva: ${c.progress} / ${c.target} ${metricLabel(c.metric)} (${p} %) do ${c.endsAt} → odměna: ${c.reward}`);
    }
    if (ev.trigger) out.push(`   spouštěč: ${ev.trigger.milestoneId ? `milník ${ev.trigger.milestoneId}` : `celkem vybráno ${ev.trigger.treasuryTotal}`}`);
    if (ev.result) out.push(`   ✔ výsledek: ${ev.result.label}${ev.result.value !== ev.result.label ? ` (${ev.result.value})` : ""} – ${ev.result.detail}`);
  }
  out.push("", `Do dílu ${nextEpisode} půjde: ${next.length ? next.map((b) => `${b.title}${b.value ? ` („${b.value}“)` : ""}`).join("; ") : "nic (žádná schválená událost)"}`);
  return out.join("\n");
}
