import type { Character, EpisodeScript, WorldState } from "../domain";

const TIME_OF_DAY: Record<string, string> = { morning: "RÁNO", day: "DEN", evening: "VEČER", night: "NOC" };

/** Lidsky čitelná (Markdown) podoba scénáře – pro CLI, export a review. */
export function formatEpisodeMarkdown(ep: EpisodeScript, world: WorldState, characters: Character[]): string {
  const name = (id: string) => characters.find((c) => c.id === id)?.name ?? id;
  const location = (id: string) => world.locations.find((l) => l.id === id)?.name ?? id;
  const out: string[] = [];

  out.push(`# Díl ${ep.episodeNumber}: ${ep.title}`);
  out.push(`_${ep.logline}_`, "");
  out.push(`- Rozhodnutí komunity: **${ep.basedOn.winningOptionId} – ${ep.basedOn.winningLabel}** (${ep.basedOn.resolutionMethod})`);
  out.push(
    ep.basedOn.outcome === "funded"
      ? `- Rozpočet: ✅ splněno`
      : `- Rozpočet: 🛠 nedostatek bodů → nouzové řešení **${ep.basedOn.appliedLabel}**`,
  );
  out.push(`- Generováno: ${ep.generatedBy.mode}${ep.generatedBy.model ? ` (${ep.generatedBy.model})` : ""}${ep.generatedBy.note ? ` – ${ep.generatedBy.note}` : ""}`);
  out.push(`- Odhadovaná délka: ${Math.round(ep.estimatedDurationSec)} s, obsazení: ${ep.cast.map(name).join(", ")}`, "");
  out.push(`## Synopse`, ep.synopsis, "");

  for (const scene of ep.scenes) {
    out.push(`## Scéna ${scene.sceneNumber} – ${location(scene.locationId).toUpperCase()} – ${TIME_OF_DAY[scene.timeOfDay] ?? scene.timeOfDay}`);
    out.push(`_${scene.summary}_`, "");
    for (const shot of scene.shots) {
      out.push(`### ${scene.sceneNumber}.${shot.shotNumber} ${shot.shotType.toUpperCase()} (${shot.durationSec}s)${shot.characters.length ? ` – ${shot.characters.map(name).join(", ")}` : ""}`);
      out.push(`**Akce:** ${shot.action}`);
      for (const d of shot.dialogue) {
        out.push(`> **${name(d.characterId).toUpperCase()}** _(${d.emotion}; ${d.delivery})_  `, `> ${d.text}`);
      }
      out.push(`- 🔊 ${shot.soundNotes}`, `- 🎨 ${shot.visualNotes}`, "");
    }
  }

  out.push(`## Hlasování pro další díl`, `**${ep.nextVote.question}**`, ep.nextVote.context, "");
  for (const o of ep.nextVote.options) {
    const income = o.effects.treasuryDelta ? `, příjem ${o.effects.treasuryDelta >= 0 ? "+" : ""}${o.effects.treasuryDelta}` : "";
    out.push(`- **${o.id}: ${o.label}** – ${o.description} (cena ${o.cost} ${world.treasury.currency}${income})`);
    if (o.cost > 0) out.push(`  - nouzové řešení: ${o.fallback.label}${o.fallback.description ? ` – ${o.fallback.description}` : ""}`);
  }
  if (ep.qa.warnings.length) {
    out.push("", "## QA upozornění", ...ep.qa.warnings.map((w) => `- ${w}`));
  }
  return out.join("\n");
}
