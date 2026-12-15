import type Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { EpisodeScriptSchema } from "../src/domain";
import {
  ClaudeScriptGenerator,
  ScriptGenerationError,
  TemplateScriptGenerator,
  assembleEpisode,
  formatEpisodeMarkdown,
  generateEpisodeScript,
  type EpisodeDraft,
  type ScriptGenerationInput,
} from "../src/script-generator";
import { evaluateRound } from "../src/voting";
import { applyEvaluation } from "../src/world-state";
import { createTestApp, SEED_ROUND, withBalance } from "./helpers";

const AT = "2026-12-10T12:00:00.000Z";

/** Vstup generátoru tak, jak ho staví closeVotingRound (svět už po rozhodnutí). */
async function inputFromSeed(balance = 120): Promise<ScriptGenerationInput> {
  const { app } = await createTestApp();
  const round = await app.getRound(SEED_ROUND);
  const before = withBalance(await app.ctx.repo.getWorld(), balance);
  const evaluation = evaluateRound(round, before, AT);
  const { world } = applyEvaluation(before, round, evaluation, AT);
  return { episodeNumber: 1, round, evaluation, world, characters: await app.getCharacters() };
}

const generatedBy = { mode: "template" as const, model: null, generatedAt: AT, note: null, usage: null };
const assemble = (input: ScriptGenerationInput, draft: EpisodeDraft) =>
  assembleEpisode({ ...input, draft, unlockableMilestoneIds: ["nova-rolba"], generatedBy });

describe("šablonový generátor", () => {
  it("vytvoří validní díl navazující na výsledek kola (nouzové řešení)", async () => {
    const input = await inputFromSeed(120);
    const ep = assemble(input, (await new TemplateScriptGenerator().generate(input)).draft);
    EpisodeScriptSchema.parse(ep);
    expect(ep.id).toBe("ep-001");
    expect(ep.basedOn).toMatchObject({ winningOptionId: "A", outcome: "fallback", appliedLabel: "Ivan zůstane za slib a guláš" });
    expect(ep.scenes.length).toBeGreaterThanOrEqual(3);
    expect(ep.nextVote.options.length).toBeGreaterThanOrEqual(2);
    expect(ep.scenes.map((s) => s.sceneNumber)).toEqual(ep.scenes.map((_, i) => i + 1));
    const lines = ep.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.dialogue));
    expect(lines.some((l) => l.characterId === "maskot-offik")).toBe(false); // maskot nemluví
    expect(formatEpisodeMarkdown(ep, input.world, input.characters)).toMatch(/nouzové řešení/i);
  });

  it("při splnění cíle vypráví jiný příběh než při nouzovém řešení", async () => {
    const funded = await inputFromSeed(500);
    const fallback = await inputFromSeed(120);
    expect(funded.evaluation.outcome).toBe("funded");
    const a = (await new TemplateScriptGenerator().generate(funded)).draft;
    const b = (await new TemplateScriptGenerator().generate(fallback)).draft;
    expect(a.title).not.toBe(b.title);
  });

  it("je deterministický", async () => {
    const input = await inputFromSeed();
    expect(await new TemplateScriptGenerator().generate(input)).toEqual(await new TemplateScriptGenerator().generate(input));
  });
});

describe("assembleEpisode", () => {
  it("opraví repliky němé postavy, délky záběrů, ceny a neznámé milníky", async () => {
    const input = await inputFromSeed();
    const draft: EpisodeDraft = {
      title: "T",
      logline: "L",
      hook: "H",
      synopsis: "S",
      scenes: [
        {
          locationId: "satna",
          timeOfDay: "day",
          summary: "x",
          shots: [
            {
              shotType: "medium",
              durationSec: 500,
              charactersInFrame: [],
              action: "Offík tančí.",
              emotions: [],
              dialogue: [
                { characterId: "maskot-offik", text: "Ahoj!", emotion: "radost", delivery: "nahlas" },
                { characterId: "brankar-ivan", text: "Hm.", emotion: "klid", delivery: "pomalu" },
              ],
              soundNotes: "",
              visualNotes: "",
            },
          ],
        },
      ],
      continuityNotes: [],
      worldFlags: [{ key: "Nový Brankář!", value: "ano" }],
      nextVote: {
        question: "?",
        context: "",
        options: [
          {
            label: "Jen jedna",
            description: "",
            cost: 9999,
            treasuryDelta: 999,
            flagsIfFunded: [{ key: "Rolba", value: "nová" }],
            unlockMilestoneIds: ["nova-rolba", "vymysleny-milnik"],
            fallbackLabel: "",
            fallbackDescription: "",
            fallbackCost: 5000,
            flagsIfFallback: [],
          },
        ],
      },
    };
    const ep = assemble(input, draft);
    const shot = ep.scenes[0]!.shots[0]!;
    expect(shot.dialogue.map((d) => d.characterId)).toEqual(["brankar-ivan"]);
    expect(shot.action).toMatch(/beze slov/);
    expect(shot.characters).toEqual(["brankar-ivan"]);
    expect(shot.durationSec).toBe(60);
    expect(ep.nextVote.options).toHaveLength(2); // doplněna druhá možnost
    const opt = ep.nextVote.options[0]!;
    expect(opt.cost).toBe(400);
    expect(opt.effects.treasuryDelta).toBe(200);
    expect(opt.effects.unlockMilestoneIds).toEqual(["nova-rolba"]);
    expect(opt.effects.setFlags).toEqual({ rolba: "nová" });
    expect(opt.fallback.cost).toBeLessThanOrEqual(opt.cost);
    expect(opt.fallback.label).not.toBe("");
    expect(ep.worldFlags).toEqual({ novy_brankar: "ano" });
    expect(ep.qa.warnings.length).toBeGreaterThanOrEqual(3);
  });
});

/** Falešný Anthropic klient – vrací předpřipravenou zprávu ze streamu. */
function fakeClient(message: Record<string, unknown>): Anthropic {
  return { beta: { messages: { stream: () => ({ finalMessage: async () => message }) } } } as unknown as Anthropic;
}
const claudeCfg = { model: "claude-opus-5-5", effort: "medium" as const, maxTokens: 32000 };

describe("Claude generátor", () => {
  it("vrátí parsed_output strukturovaného výstupu", async () => {
    const input = await inputFromSeed();
    const { draft } = await new TemplateScriptGenerator().generate(input);
    const gen = new ClaudeScriptGenerator(
      claudeCfg,
      fakeClient({ stop_reason: "end_turn", parsed_output: draft, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 20 } }),
    );
    const out = await gen.generate(input);
    expect(out.draft.title).toBe(draft.title);
    expect(out.usage).toEqual({ inputTokens: 10, outputTokens: 20 });
  });

  it("díl kratší než povinné minimum (8 min) → Claude ho jednou přepíše s pokynem k délce", async () => {
    const base = await inputFromSeed();
    const input: ScriptGenerationInput = { ...base, format: { kind: "full_episode", targetSec: 540, minSec: 480, maxSec: 720, maxScenes: null } };
    const { draft: full } = await new TemplateScriptGenerator().generate(input);
    const short = { ...full, scenes: full.scenes.slice(0, 3) };
    const calls: ScriptGenerationInput[] = [];
    const claude = {
      mode: "claude" as const,
      async generate(i: ScriptGenerationInput) {
        calls.push(i);
        return { draft: calls.length === 1 ? short : full, model: "claude-opus-5-5", usage: { inputTokens: 10, outputTokens: 20 } };
      },
    };
    const ep = await generateEpisodeScript(input, { generator: claude, fallback: null, now: AT });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.lengthFeedback).toBeUndefined();
    expect(calls[1]!.lengthFeedback).toMatch(/povinné minimum je 480 s/);
    expect(ep.estimatedDurationSec).toBeGreaterThanOrEqual(480);
    expect(ep.generatedBy.note).toMatch(/minimální délce/);
    expect(ep.generatedBy.usage).toEqual({ inputTokens: 20, outputTokens: 40 });
    expect(ep.qa.warnings.filter((w) => w.includes("minimum"))).toEqual([]);

    // Když ani přepis nestačí, díl dostane varování (a kontrola tempa ho zastaví).
    const stubborn = { mode: "claude" as const, generate: async () => ({ draft: short, model: "claude-opus-5-5", usage: null }) };
    const still = await generateEpisodeScript(input, { generator: stubborn, fallback: null, now: AT });
    expect(still.qa.warnings.some((w) => /méně než povinné minimum 480 s/.test(w))).toBe(true);
  });

  it("odmítnutí → ScriptGenerationError → záložní šablona", async () => {
    const input = await inputFromSeed();
    const claude = new ClaudeScriptGenerator(claudeCfg, fakeClient({ stop_reason: "refusal", stop_details: { category: "cyber" }, parsed_output: null }));
    await expect(claude.generate(input)).rejects.toBeInstanceOf(ScriptGenerationError);
    const ep = await generateEpisodeScript(input, { generator: claude, fallback: new TemplateScriptGenerator(), now: AT });
    expect(ep.generatedBy.mode).toBe("template");
    expect(ep.generatedBy.note ?? "").toMatch(/odmítl/);
  });
});
