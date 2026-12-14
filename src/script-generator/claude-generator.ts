import { pickIds } from "../story-library";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Effort } from "../config";
import { buildEpisodeDraftSchema } from "./draft-schema";
import { buildSystemPrompt, buildUserPrompt } from "./prompt";
import { ScriptGenerationError, type GeneratedDraft, type ScriptGenerationInput, type ScriptGenerator } from "./types";

export interface ClaudeGeneratorOptions {
  model: string;
  effort: Effort;
  maxTokens: number;
}

/**
 * Generátor scénáře přes Claude API.
 *  - structured outputs (Zod schéma) → odpověď je vždy validní JSON konceptu dílu,
 *  - streaming → velký max_tokens bez rizika HTTP timeoutu,
 *  - server-side fallback → pokud model požadavek odmítne, API ho zkusí na záložním modelu.
 * Přihlašovací údaje bere SDK z prostředí (ANTHROPIC_API_KEY apod.).
 */
export class ClaudeScriptGenerator implements ScriptGenerator {
  readonly mode = "claude" as const;
  private readonly client: Anthropic;

  constructor(
    private readonly options: ClaudeGeneratorOptions,
    client?: Anthropic,
  ) {
    this.client = client ?? new Anthropic();
  }

  async generate(input: ScriptGenerationInput): Promise<GeneratedDraft> {
    const active = input.characters.filter((c) => c.status === "active");
    const schema = buildEpisodeDraftSchema(
      active.map((c) => c.id),
      input.world.locations.map((l) => l.id),
    );

    let message;
    try {
      const stream = this.client.beta.messages.stream({
        model: this.options.model,
        max_tokens: this.options.maxTokens,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: {
          effort: this.options.effort,
          format: betaZodOutputFormat(schema),
        },
        system: [
          {
            type: "text",
            text: buildSystemPrompt(input.world, input.characters),
            cache_control: { type: "ephemeral" },
          },
        ],
        messages: [{ role: "user", content: buildUserPrompt(input) }],
      });
      message = await stream.finalMessage();
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        throw new ScriptGenerationError("Claude API: neplatný nebo chybějící API klíč.", err);
      }
      if (err instanceof Anthropic.RateLimitError) {
        throw new ScriptGenerationError("Claude API: překročen limit požadavků, zkus to později.", err);
      }
      if (err instanceof Anthropic.APIError) {
        throw new ScriptGenerationError(`Claude API chyba ${err.status ?? ""}: ${err.message}`, err);
      }
      throw new ScriptGenerationError(`Volání Claude selhalo: ${(err as Error).message}`, err);
    }

    if (message.stop_reason === "refusal") {
      throw new ScriptGenerationError(
        `Model odmítl napsat díl (${message.stop_details?.category ?? "bez kategorie"}).`,
      );
    }
    if (message.stop_reason === "max_tokens") {
      throw new ScriptGenerationError("Odpověď byla useknuta (max_tokens) – zvyš CLAUDE_MAX_TOKENS.");
    }
    if (!message.parsed_output) {
      throw new ScriptGenerationError("Model nevrátil validní strukturovaný scénář.");
    }

    return {
      draft: message.parsed_output,
      model: message.model,
      usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
      // Claude dostal výběr z katalogu jako inspiraci – eviduje se jako „nabídnuto“, aby se příště nabídlo jiné.
      library: input.inspiration ? pickIds(input.inspiration) : [],
    };
  }
}
