import type { AppConfig } from "../config";
import type { EpisodeScript, GeneratedBy } from "../domain";
import { checkCommunityIncorporation } from "../community-events/brief";
import { assembleEpisode } from "./assemble";
import { ClaudeScriptGenerator } from "./claude-generator";
import { TemplateScriptGenerator } from "./template-generator";
import type { GeneratedDraft, ScriptGenerationInput, ScriptGenerator } from "./types";

export * from "./types";
export * from "./assemble";
export * from "./format";
export { buildEpisodeDraftSchema, type EpisodeDraft, type EpisodeDraftSchema } from "./draft-schema";
export { ClaudeScriptGenerator, TemplateScriptGenerator };

/** Vybere generátor podle konfigurace (auto = Claude, pokud je klíč; jinak šablona). */
export function createScriptGenerator(config: AppConfig): ScriptGenerator {
  const useClaude =
    config.scriptGenerator === "claude" || (config.scriptGenerator === "auto" && config.claude.hasCredentials);
  return useClaude ? new ClaudeScriptGenerator(config.claude) : new TemplateScriptGenerator();
}

export interface GenerateOptions {
  generator: ScriptGenerator;
  /** Záložní generátor při selhání hlavního (null = chybu propagovat). */
  fallback: ScriptGenerator | null;
  now: string;
  /** Poznámka k režimu (např. rozhodnutí rozpočtu „šablona místo Claude“) – uloží se do generatedBy.note. */
  note?: string | null;
}

/** Vygeneruje koncept dílu (s případným fallbackem) a sestaví z něj finální EpisodeScript. */
export async function generateEpisodeScript(input: ScriptGenerationInput, opts: GenerateOptions): Promise<EpisodeScript> {
  let generated: GeneratedDraft;
  let generatedBy: GeneratedBy;
  try {
    generated = await opts.generator.generate(input);
    generatedBy = { mode: opts.generator.mode, model: generated.model, generatedAt: opts.now, note: opts.note ?? null, usage: generated.usage };
  } catch (err) {
    if (!opts.fallback || opts.fallback === opts.generator) throw err;
    console.warn(`[script-generator] ${opts.generator.mode} selhal, použije se ${opts.fallback.mode}: ${(err as Error).message}`);
    generated = await opts.fallback.generate(input);
    generatedBy = {
      mode: opts.fallback.mode,
      model: generated.model,
      generatedAt: opts.now,
      note: `Záložní režim – ${opts.generator.mode} selhal: ${(err as Error).message}`,
      usage: generated.usage,
    };
  }

  const episode = assembleEpisode({
    draft: generated.draft,
    episodeNumber: input.episodeNumber,
    round: input.round,
    evaluation: input.evaluation,
    characters: input.characters,
    unlockableMilestoneIds: input.world.milestones.filter((m) => !m.reached).map((m) => m.id),
    generatedBy,
  });
  // Krok 8: ověř, že komunitní události v dílu opravdu jsou; zapiš je i použité nápady z katalogu.
  const briefs = input.community ?? [];
  const library = generated.library ?? [];
  if (briefs.length === 0 && library.length === 0) return episode;
  const { community, warnings } = checkCommunityIncorporation(episode, briefs, library.map((l) => l.itemId));
  return { ...episode, community, qa: { warnings: [...episode.qa.warnings, ...warnings] } };
}
