import assert from "node:assert/strict";
import { test } from "node:test";
import type Anthropic from "@anthropic-ai/sdk";
import { EpisodeScriptSchema } from "../src/domain";
import {
  ClaudeScriptGenerator,
  ScriptGenerationError,
  TemplateScriptGenerator,
  assembleEpisode,
  generateEpisodeScript,
  type EpisodeDraftSchema,
  type ScriptGenerationInput,
} from "../src/script-generator";
import type { z } from "zod";
import { createTestApp } from "./helpers";

async function inputFromSeed(): Promise<ScriptGenerationInput> {
  const { app } = await createTestApp();
  const { round } = await app.closeRound("round-ep002-seed");
  return {
    episodeNumber: 2,
    round,
    world: await app.ctx.repo.getWorld(),
    characters: await app.getCharacters(),
  };
}

const generatedBy = { mode: "template" as const, model: null, generatedAt: "2026-12-10T12:00:00.000Z", note: null, usage: null };

test("šablonový generátor vytvoří validní díl navazující na vítěznou volbu", async () => {
  const input = await inputFromSeed();
  const { draft } = await new TemplateScriptGenerator().generate(input);
  const ep = assembleEpisode({ draft, episodeNumber: 2, round: input.round, characters: input.characters, generatedBy });
  EpisodeScriptSchema.parse(ep);
  assert.equal(ep.id, "ep-002");
  assert.equal(ep.basedOn.winningOptionId, "A");
  assert.ok(ep.scenes.length >= 3);
  assert.ok(ep.nextVote.options.length >= 2);
  assert.deepEqual(ep.scenes.map((s) => s.sceneNumber), ep.scenes.map((_, i) => i + 1));
  // maskot nikdy nemluví
  const lines = ep.scenes.flatMap((s) => s.shots.flatMap((sh) => sh.dialogue));
  assert.ok(!lines.some((l) => l.characterId === "maskot-offik"));
});

test("šablonový generátor je deterministický", async () => {
  const input = await inputFromSeed();
  const a = await new TemplateScriptGenerator().generate(input);
  const b = await new TemplateScriptGenerator().generate(input);
  assert.deepEqual(a, b);
});

test("assembleEpisode opraví repliky němé postavy, délky záběrů a dopady na kasu", async () => {
  const input = await inputFromSeed();
  const draft: z.infer<EpisodeDraftSchema> = {
    title: "T",
    logline: "L",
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
    nextVote: { question: "?", context: "", options: [{ label: "Jen jedna", description: "", treasuryDelta: 999 }] },
  };
  const ep = assembleEpisode({ draft, episodeNumber: 2, round: input.round, characters: input.characters, generatedBy });
  const shot = ep.scenes[0]!.shots[0]!;
  assert.deepEqual(shot.dialogue.map((d) => d.characterId), ["brankar-ivan"]);
  assert.match(shot.action, /beze slov/);
  assert.deepEqual(shot.characters, ["brankar-ivan"]); // mluvčí doplněn do záběru, němá replika odstraněna
  assert.equal(shot.durationSec, 60);
  assert.equal(ep.nextVote.options.length, 2);
  assert.equal(ep.nextVote.options[0]!.effects.treasuryDelta, 100);
  assert.deepEqual(ep.worldFlags, { novy_brankar: "ano" });
  assert.ok(ep.qa.warnings.length >= 3);
});

/** Falešný Anthropic klient – vrací předpřipravenou zprávu ze streamu. */
function fakeClient(message: Record<string, unknown>): Anthropic {
  return {
    beta: { messages: { stream: () => ({ finalMessage: async () => message }) } },
  } as unknown as Anthropic;
}

test("Claude generátor vrátí parsed_output strukturovaného výstupu", async () => {
  const input = await inputFromSeed();
  const { draft } = await new TemplateScriptGenerator().generate(input);
  const gen = new ClaudeScriptGenerator(
    { model: "claude-opus-5-5", effort: "medium", maxTokens: 32000 },
    fakeClient({ stop_reason: "end_turn", parsed_output: draft, model: "claude-opus-5-5", usage: { input_tokens: 10, output_tokens: 20 } }),
  );
  const out = await gen.generate(input);
  assert.equal(out.draft.title, draft.title);
  assert.deepEqual(out.usage, { inputTokens: 10, outputTokens: 20 });
});

test("odmítnutí modelem → ScriptGenerationError → záložní šablona", async () => {
  const input = await inputFromSeed();
  const claude = new ClaudeScriptGenerator(
    { model: "claude-opus-5-5", effort: "medium", maxTokens: 32000 },
    fakeClient({ stop_reason: "refusal", stop_details: { category: "cyber" }, parsed_output: null }),
  );
  await assert.rejects(claude.generate(input), ScriptGenerationError);

  const ep = await generateEpisodeScript(input, { generator: claude, fallback: new TemplateScriptGenerator(), now: generatedBy.generatedAt });
  assert.equal(ep.generatedBy.mode, "template");
  assert.match(ep.generatedBy.note ?? "", /odmítl/);
});
