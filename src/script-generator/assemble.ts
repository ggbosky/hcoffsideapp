import type { Character, EpisodeScript, FlagValue, GeneratedBy, RoundEvaluation, Scene, VoteOption, VotingRound } from "../domain";
import type { EpisodeDraft } from "./draft-schema";

const OPTION_IDS = ["A", "B", "C", "D"] as const;
const MIN_SHOT_SEC = 1;
const MAX_SHOT_SEC = 60;
const MAX_COST = 400;
const MIN_TREASURY_DELTA = -100;
const MAX_TREASURY_DELTA = 200;

export const episodeId = (n: number) => `ep-${String(n).padStart(3, "0")}`;

export interface AssembleInput {
  draft: EpisodeDraft;
  episodeNumber: number;
  round: VotingRound;
  evaluation: RoundEvaluation;
  characters: Character[];
  /** ID milníků, které smí návrh dalšího hlasování odemknout. */
  unlockableMilestoneIds: readonly string[];
  generatedBy: GeneratedBy;
}

/**
 * Z konceptu (LLM/šablona) sestaví finální EpisodeScript: doplní číslování, metadata a ID,
 * ohlídá rozsahy a pravidla postav. Co opraví, zapíše do qa.warnings.
 */
export function assembleEpisode({
  draft,
  episodeNumber,
  round,
  evaluation,
  characters,
  unlockableMilestoneIds,
  generatedBy,
}: AssembleInput): EpisodeScript {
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

  const winner = round.options.find((o) => o.id === evaluation.winnerOptionId)!;

  // Návrh dalšího hlasování: 2–4 možnosti, ID A–D, rozumné ceny a dopady na kasu.
  const blank = { cost: 0, treasuryDelta: 0, flagsIfFunded: [], unlockMilestoneIds: [], fallbackLabel: "", fallbackDescription: "", fallbackCost: 0, flagsIfFallback: [] };
  let proposed = draft.nextVote.options.slice(0, OPTION_IDS.length);
  if (draft.nextVote.options.length > OPTION_IDS.length) warnings.push("nextVote: nadbytečné možnosti oříznuty na 4.");
  if (proposed.length < 2) {
    warnings.push("nextVote: méně než 2 možnosti – doplněna neutrální možnost.");
    proposed = [...proposed, { ...blank, label: "Nechat to plynout", description: "Klub nic nepodnikne a počká, co přijde." }];
    if (proposed.length < 2) proposed.unshift({ ...blank, label: "Jednat hned", description: "Klub se rozhodne okamžitě." });
  }
  const clamp = (v: number, min: number, max: number, what: string) => {
    const c = Math.max(min, Math.min(max, Math.round(Number.isFinite(v) ? v : 0)));
    if (c !== v) warnings.push(`nextVote: ${what} upraveno z ${v} na ${c}.`);
    return c;
  };
  const nextOptions: VoteOption[] = proposed.map((o, i) => {
    const id = OPTION_IDS[i]!;
    const cost = clamp(o.cost, 0, MAX_COST, `${id}.cost`);
    return {
      id,
      label: o.label,
      description: o.description,
      cost,
      effects: {
        treasuryDelta: clamp(o.treasuryDelta, MIN_TREASURY_DELTA, MAX_TREASURY_DELTA, `${id}.treasuryDelta`),
        setFlags: toFlags(o.flagsIfFunded),
        unlockMilestoneIds: o.unlockMilestoneIds.filter((mid) => {
          const ok = unlockableMilestoneIds.includes(mid);
          if (!ok) warnings.push(`nextVote ${id}: neznámý/již dosažený milník „${mid}“ vynechán.`);
          return ok;
        }),
      },
      fallback: {
        label: o.fallbackLabel || `${o.label} (nouzově)`,
        description: o.fallbackDescription,
        cost: clamp(o.fallbackCost, 0, cost, `${id}.fallbackCost`),
        effects: { treasuryDelta: 0, setFlags: toFlags(o.flagsIfFallback), unlockMilestoneIds: [] },
      },
    };
  });

  const worldFlags = toFlags(draft.worldFlags);

  return {
    id: episodeId(episodeNumber),
    episodeNumber,
    title: draft.title,
    logline: draft.logline,
    ...(draft.hook?.trim() ? { hook: draft.hook.trim() } : {}),
    synopsis: draft.synopsis,
    basedOn: {
      roundId: round.id,
      question: round.question,
      winningOptionId: winner.id,
      winningLabel: winner.label,
      resolutionMethod: evaluation.method,
      outcome: evaluation.outcome,
      appliedLabel: evaluation.applied.label,
      appliedDescription: evaluation.applied.description,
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
    audio: null,
    video: null,
  };
}

/** Pole {key, value} → objekt příznaků se znormalizovanými klíči („Nový Brankář!“ → novy_brankar). */
function toFlags(items: readonly { key: string; value: string }[]): Record<string, FlagValue> {
  const flags: Record<string, FlagValue> = {};
  for (const { key, value } of items) {
    const k = key
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "") // odstraní diakritiku
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (k) flags[k] = value;
  }
  return flags;
}
