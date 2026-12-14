import { describe, expect, it } from "vitest";
import { MockTTSProvider, type TTSProvider, type TTSRequest } from "../src/audio";
import { checkBudget, emptyLedger, type BudgetConfig, type BudgetLedger } from "../src/budget";
import { loadConfig } from "../src/config";
import type { OperationsConfig } from "../src/operations-config";
import { TemplateScriptGenerator, type ScriptGenerationInput, type ScriptGenerator } from "../src/script-generator";
import { createTestApp, SEED_ROUND } from "./helpers";

const base = loadConfig({ IMAGE_PROVIDER: "local" });
const ops = (patch: (o: OperationsConfig) => void): OperationsConfig => {
  const o = structuredClone(base.operations);
  patch(o);
  return o;
};

const budgetCfg = (over: Partial<BudgetConfig> = {}): BudgetConfig => ({
  ...structuredClone(base.operations.budget),
  mode: "fallback",
  perEpisode: { totalUsd: 2, llmUsd: 1, ttsUsd: 1, imagesUsd: 1 },
  daily: { totalUsd: 3, llmUsd: null, ttsUsd: null, imagesUsd: null },
  limits: { maxScenes: 20, maxLines: 200, maxChars: 10_000, maxImages: 20 },
  ...over,
});

const NOW = "2026-12-14T10:00:00.000Z";
const ledgerWith = (amounts: [service: "llm" | "tts" | "images", amount: number, episodeId: string | null][]): BudgetLedger => {
  const l = emptyLedger("USD");
  amounts.forEach(([service, amount, episodeId], i) =>
    l.entries.push({ id: `e${i}`, at: NOW, day: "2026-12-14", environment: "test", episodeId, service, provider: "x", amount, quantity: 1, unit: "x", note: "" }),
  );
  return l;
};

/** „Placený“ TTS pro testy: stejné ticho jako mock, ale tváří se jako ElevenLabs (silent=false). */
class PaidFakeTTS implements TTSProvider {
  readonly name = "elevenlabs";
  readonly silent = false;
  readonly cacheKey = "paid-fake";
  calls = 0;
  private readonly mock = new MockTTSProvider(base.audio.tts.mock);
  checkVoice() {
    return null;
  }
  synthesize(req: TTSRequest) {
    this.calls++;
    return this.mock.synthesize(req);
  }
}

/** „Claude“ pro testy: šablonový koncept, ale se spotřebou tokenů jako skutečné API. */
class FakeClaude implements ScriptGenerator {
  readonly mode = "claude" as const;
  calls = 0;
  async generate(input: ScriptGenerationInput) {
    this.calls++;
    const g = await new TemplateScriptGenerator().generate(input);
    return { ...g, model: "claude-opus-5-5", usage: { inputTokens: 7000, outputTokens: 14000 } };
  }
}

describe("budget guard: rozhodnutí před placeným krokem", () => {
  it("v limitu → proceed; denní strop → fallback; režim block → block; off → jen varování", () => {
    const input = { ledger: ledgerWith([["tts", 2.5, "ep-001"]]), service: "tts" as const, episodeId: "ep-002", now: NOW, hasFallback: true };
    expect(checkBudget({ ...input, config: budgetCfg(), estimate: 0.3 }).action).toBe("proceed");

    const over = checkBudget({ ...input, config: budgetCfg(), estimate: 0.8 });
    expect(over.action).toBe("fallback");
    expect(over.reasons.join(" ")).toContain("Denní strop celkem");
    expect(over.message).toContain("mock hlasy");
    expect(over.spent.day.total).toBe(2.5);

    expect(checkBudget({ ...input, config: budgetCfg({ mode: "block" }), estimate: 0.8 }).action).toBe("block");
    expect(checkBudget({ ...input, config: budgetCfg(), estimate: 0.8, hasFallback: false }).action).toBe("block");
    expect(checkBudget({ ...input, config: budgetCfg({ mode: "off" }), estimate: 0.8 }).action).toBe("warn");
  });

  it("strop na díl a limity rozsahu (scény, znaky)", () => {
    const ledger = ledgerWith([["llm", 0.9, "ep-001"]]);
    const llm = checkBudget({ config: budgetCfg(), ledger, service: "llm", episodeId: "ep-001", estimate: 0.2, now: NOW, hasFallback: true });
    expect(llm.action).toBe("fallback");
    expect(llm.reasons[0]).toContain("Strop na díl ep-001 – Scénář (LLM)");
    // jiný díl stejný strop nevyčerpal
    expect(checkBudget({ config: budgetCfg(), ledger, service: "llm", episodeId: "ep-002", estimate: 0.2, now: NOW, hasFallback: true }).action).toBe("proceed");

    const scope = checkBudget({ config: budgetCfg(), ledger: emptyLedger("USD"), service: "tts", episodeId: "ep-001", estimate: 0.01, now: NOW, hasFallback: true, scope: { scenes: 30, chars: 20_000 } });
    expect(scope.action).toBe("fallback");
    expect(scope.reasons).toEqual(["Počet scén: 30 > limit 20", "Znaků k namluvení: 20000 > limit 10000"]);

    const unknown = checkBudget({ config: budgetCfg(), ledger: emptyLedger("USD"), service: "llm", episodeId: null, estimate: null, now: NOW, hasFallback: true });
    expect(unknown.action).toBe("proceed");
    expect(unknown.notes[0]).toContain("není v ceníku");
  });

  it("den podle časového pásma rozpočtu", () => {
    // 23:30 UTC 13. 12. je v Praze už 14. 12. → útrata z 14. 12. se počítá
    const late = checkBudget({ config: budgetCfg(), ledger: ledgerWith([["tts", 2.9, null]]), service: "tts", episodeId: null, estimate: 0.2, now: "2026-12-13T23:30:00.000Z", hasFallback: true });
    expect(late.day).toBe("2026-12-14");
    expect(late.action).toBe("fallback");
  });
});

describe("budget guard v aplikaci", () => {
  it("TTS nad strop → mock hlasy s jasnou hláškou; v limitu → placený poskytovatel a evidence útraty", async () => {
    const paid = new PaidFakeTTS();
    const tight = await createTestApp({ tts: paid, config: { operations: ops((o) => (o.budget.perEpisode.ttsUsd = 0.01)) } });
    await tight.app.closeRoundAndGenerate();
    const ep = await tight.app.generateEpisodeAudio("ep-001");
    expect(ep.audio?.provider).toBe("mock");
    expect(paid.calls).toBe(0);
    const status = await tight.app.budgetStatus();
    expect(status.decisions[0]).toMatchObject({ service: "tts", action: "fallback", episodeId: "ep-001" });
    expect(status.spentToday.total).toBe(0);
    const view = await tight.app.pipelineView("ep-001");
    expect(view.steps.find((s) => s.step === "audio")?.note).toContain("přepínám na mock hlasy");

    const roomy = await createTestApp({ tts: new PaidFakeTTS(), config: { operations: ops((o) => (o.budget.perEpisode.ttsUsd = 50)) } });
    await roomy.app.closeRoundAndGenerate();
    const ep2 = await roomy.app.generateEpisodeAudio("ep-001");
    expect(ep2.audio?.provider).toBe("elevenlabs");
    const s2 = await roomy.app.budgetStatus();
    expect(s2.spentToday.byService.tts).toBeGreaterThan(0);
    expect(s2.recent[0]).toMatchObject({ service: "tts", episodeId: "ep-001", provider: "elevenlabs", unit: "znaky" });
    expect(s2.episodes).toEqual([{ episodeId: "ep-001", spent: expect.objectContaining({ total: s2.spentToday.total }) }]);

    // Druhé namluvení je celé z cache → odhad 0 → v limitu i při téměř vyčerpaném stropu
    const again = await roomy.app.generateEpisodeAudio("ep-001");
    expect(again.audio?.provider).toBe("elevenlabs");
  });

  it("TTS v režimu block → krok selže (stav běhu failed), nic se nenamluví", async () => {
    const paid = new PaidFakeTTS();
    const t = await createTestApp({ tts: paid, config: { operations: ops((o) => Object.assign(o.budget, { mode: "block", limits: { ...o.budget.limits, maxScenes: 2 } })) } });
    await t.app.closeRoundAndGenerate();
    await expect(t.app.generateEpisodeAudio("ep-001")).rejects.toMatchObject({ code: "budget_exceeded" });
    expect(paid.calls).toBe(0);
    const view = await t.app.pipelineView("ep-001");
    expect(view.stage).toBe("failed");
    expect(view.failure).toMatchObject({ step: "audio", code: "budget_exceeded" });
    expect(view.failure?.reason).toContain("Počet scén");
  });

  it("scénář: nad strop → šablona místo Claude (poznámka v dílu); v limitu → Claude a útrata za tokeny", async () => {
    const claude = new FakeClaude();
    const t = await createTestApp({ generator: claude, config: { operations: ops((o) => (o.budget.perEpisode.llmUsd = 0)) } });
    await t.app.castVote(SEED_ROUND, { voterId: "fan", optionId: "A" });
    const r = await t.app.closeRoundAndGenerate();
    expect(claude.calls).toBe(0);
    expect(r.episode.generatedBy.mode).toBe("template");
    expect(r.episode.generatedBy.note).toContain("šablonový generátor");

    const ok = new FakeClaude();
    const t2 = await createTestApp({ generator: ok });
    const r2 = await t2.app.closeRoundAndGenerate();
    expect(r2.episode.generatedBy.mode).toBe("claude");
    const s = await t2.app.budgetStatus();
    // 7000 × 4 $/M + 14000 × 20 $/M = 0,308 $
    expect(s.spentToday.byService.llm).toBeCloseTo(0.308, 4);
    expect(s.recent[0]).toMatchObject({ service: "llm", episodeId: "ep-001", provider: "claude-opus-5-5" });
  });
});
