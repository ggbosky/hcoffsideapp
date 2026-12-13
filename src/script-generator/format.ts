import type { Character, EpisodeScript, WorldState } from "../domain";

/** Časový kód m:ss.s pro scénář s namluveným audiem. */
const tc = (sec: number | undefined) => {
  if (sec === undefined) return "";
  const t = Math.round(sec * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, "0")}`;
};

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
  out.push(`- Odhadovaná délka: ${Math.round(ep.estimatedDurationSec)} s, obsazení: ${ep.cast.map(name).join(", ")}`);
  if (ep.audio) {
    out.push(
      `- 🎙 Audio: **${tc(ep.audio.totalDurationSeconds)}** (cíl ${tc(ep.audio.targetDurationSeconds)}), ${ep.audio.lines} replik, ${ep.audio.provider}${ep.audio.silent ? " – tiché zástupné klipy" : ""}`,
    );
  }
  out.push("");
  out.push(`## Synopse`, ep.synopsis, "");

  for (const scene of ep.scenes) {
    const sceneTime =
      scene.startTimeSeconds !== undefined ? ` [${tc(scene.startTimeSeconds)}, ${scene.durationSeconds?.toFixed(1)} s]` : "";
    out.push(`## Scéna ${scene.sceneNumber} – ${location(scene.locationId).toUpperCase()} – ${TIME_OF_DAY[scene.timeOfDay] ?? scene.timeOfDay}${sceneTime}`);
    out.push(`_${scene.summary}_`, "");
    for (const shot of scene.shots) {
      const shotTime = shot.startTimeSeconds !== undefined ? ` ⏱ ${tc(shot.startTimeSeconds)}–${tc(shot.endTimeSeconds)}` : "";
      out.push(`### ${scene.sceneNumber}.${shot.shotNumber} ${shot.shotType.toUpperCase()} (${shot.durationSec}s)${shotTime}${shot.characters.length ? ` – ${shot.characters.map(name).join(", ")}` : ""}`);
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
