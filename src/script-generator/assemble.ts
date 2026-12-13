import type { Character, EpisodeScript, FlagValue, GeneratedBy, Scene, VoteOption, VotingRound } from "../domain";
import type { EpisodeDraft } from "./draft-schema";

const OPTION_IDS = ["A", "B", "C", "D"] as const;
const MIN_SHOT_SEC = 1;
const MAX_SHOT_SEC = 60;
const MAX_TREASURY_DELTA = 100;

export const episodeId = (n: number) => `ep-${String(n).padStart(3, "0")}`;

export interface AssembleInput {
  draft: EpisodeDraft;
  episodeNumber: number;
  round: VotingRound;
  characters: Character[];
  generatedBy: GeneratedBy;
}

/**
 * Z konceptu (LLM/šablona) sestaví finální EpisodeScript: doplní číslování, metadata a ID,
 * ohlídá rozsahy a pravidla postav. Co opraví, zapíše do qa.warnings.
 */
export function assembleEpisode({ draft, episodeNumber, round, characters, generatedBy }: AssembleInput): EpisodeScript {
  const warnings: string[] = [];
  const byId = new Map(characters.map((c) => [c.id, c]));
  const cast = new Set<string>();

  const scenes: Scene[] = draft.scenes
    .filter((s) => s.shots.length > 0)
    .map((scene, si) => ({
      sceneNumber: si + 1,
      locationId: scene.locationId,
      timeOfDay: scene.timeOfDay,
      summary: scene.summary,
      shots: scene.shots.map((shot, shi) => {
        const where = `scéna ${si + 1}, záběr ${shi + 1}`;
        let action = shot.action;
        const dialogue = shot.dialogue.filter((line) => {
          const c = byId.get(line.characterId);
          if (c && !c.canSpeak) {
            warnings.push(`${where}: ${c.name} nemluví – replika „${line.text}“ převedena na akci.`);
            action += ` (${c.name} beze slov vyjadřuje: ${line.text})`;
            return false;
          }
          return true;
        });

        const inFrame = new Set(shot.charactersInFrame);
        for (const line of dialogue) inFrame.add(line.characterId); // kdo mluví, je v záběru
        for (const id of inFrame) {
          cast.add(id);
          const c = byId.get(id);
          if (c && c.status !== "active") warnings.push(`${where}: postava ${c.name} má status ${c.status}.`);
        }

        let durationSec = Number.isFinite(shot.durationSec) ? shot.durationSec : 5;
        if (durationSec < MIN_SHOT_SEC || durationSec > MAX_SHOT_SEC) {
          warnings.push(`${where}: délka ${durationSec}s upravena do rozsahu ${MIN_SHOT_SEC}–${MAX_SHOT_SEC}s.`);
          durationSec = Math.min(MAX_SHOT_SEC, Math.max(MIN_SHOT_SEC, durationSec));
        }

        return {
          shotNumber: shi + 1,
          shotType: shot.shotType,
          durationSec,
          characters: [...inFrame],
          action,
          emotions: shot.emotions,
          dialogue,
          soundNotes: shot.soundNotes,
          visualNotes: shot.visualNotes,
        };
      }),
    }));

  if (scenes.length === 0) throw new Error("Vygenerovaný díl neobsahuje žádnou scénu se záběrem.");

  const winner = round.options.find((o) => o.id === round.result!.winnerOptionId)!;

  // Návrh dalšího hlasování: 2–4 možnosti, ID A–D, omezený dopad na kasu.
  let proposed = draft.nextVote.options.slice(0, OPTION_IDS.length);
  if (draft.nextVote.options.length > OPTION_IDS.length) warnings.push("nextVote: nadbytečné možnosti oříznuty na 4.");
  if (proposed.length < 2) {
    warnings.push("nextVote: méně než 2 možnosti – doplněna neutrální možnost.");
    proposed = [...proposed, { label: "Nechat to plynout", description: "Klub nic nepodnikne a počká, co přijde.", treasuryDelta: 0 }];
    if (proposed.length < 2) proposed.unshift({ label: "Jednat hned", description: "Klub se rozhodne okamžitě.", treasuryDelta: 0 });
  }
  const nextOptions: VoteOption[] = proposed.map((o, i) => {
    const clamped = Math.max(-MAX_TREASURY_DELTA, Math.min(MAX_TREASURY_DELTA, Math.round(o.treasuryDelta)));
    if (clamped !== o.treasuryDelta) warnings.push(`nextVote ${OPTION_IDS[i]}: treasuryDelta upraveno na ${clamped}.`);
    return { id: OPTION_IDS[i]!, label: o.label, description: o.description, effects: { treasuryDelta: clamped, setFlags: {} } };
  });

  const worldFlags: Record<string, FlagValue> = {};
  for (const { key, value } of draft.worldFlags) {
    const k = key
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // odstraní diakritiku
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (k) worldFlags[k] = value;
  }

  return {
    id: episodeId(episodeNumber),
    episodeNumber,
    title: draft.title,
    logline: draft.logline,
    synopsis: draft.synopsis,
    basedOn: {
      roundId: round.id,
      question: round.question,
      winningOptionId: winner.id,
      winningLabel: winner.label,
      resolutionMethod: round.result!.method,
    },
    generatedBy,
    cast: [...cast],
    estimatedDurationSec: scenes.flatMap((s) => s.shots).reduce((sum, s) => sum + s.durationSec, 0),
    scenes,
    continuityNotes: draft.continuityNotes,
    worldFlags,
    nextVote: { question: draft.nextVote.question, context: draft.nextVote.context, options: nextOptions },
    nextRoundId: null,
    qa: { warnings },
    production: { status: "script_only", steps: [] },
  };
}
