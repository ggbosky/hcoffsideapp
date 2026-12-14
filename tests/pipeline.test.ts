import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findFfmpeg } from "../src/renderer";
import type { ScriptGenerator } from "../src/script-generator";
import { TemplateScriptGenerator } from "../src/script-generator";
import { createTestApp, SEED_ROUND } from "./helpers";

const ffmpeg = await findFfmpeg(process.env.FFMPEG_PATH ?? null);

describe("pipeline: uzavření kola → díl → další kolo → postprodukce", () => {
  it("celá smyčka přes dvě epizody", async () => {
    const { app, dir } = await createTestApp();

    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 }); // B = 2 + 6 = 8 > A = 4
    const first = await app.closeRoundAndGenerate();
    expect(first.episode.id).toBe("ep-002");
    expect(first.episode.basedOn).toMatchObject({ winningOptionId: "B", outcome: "funded" });
    expect(first.closedRound).toMatchObject({ status: "closed", episodeId: "ep-002", nextRoundId: first.nextRound.id });
    expect(first.nextRound).toMatchObject({ status: "open", forEpisode: 3 });
    expect(first.episode.nextRoundId).toBe(first.nextRound.id);
    // Další kolo převzalo možnosti z dílu včetně ceny a nouzového řešení
    expect(first.nextRound.options.map((o) => o.label)).toEqual(first.episode.nextVote.options.map((o) => o.label));
    expect(first.nextRound.options.every((o) => o.fallback.cost <= o.cost)).toBe(true);

    let s = await app.snapshot();
    expect(s.world.currentEpisode).toBe(2);
    expect(s.world.flags.ivan_v_klubu).toBe(false);
    expect(s.world.activeRoundId).toBe(first.nextRound.id);
    expect(s.world.storyLog.at(-1)?.episode).toBe(2);
    expect(s.world.treasury.balance).toBe(120 + 1 + 5 + 150); // hlas + boost + prodej Ivana
    expect(s.world.milestones.find((m) => m.id === "nove-dresy")?.reached).toBe(true);

    // Druhé kolo bez hlasů → kvórum nedosaženo → výchozí (nejlevnější) možnost
    const second = await app.closeRoundAndGenerate();
    expect(second.episode.id).toBe("ep-003");
    expect(second.evaluation.method).toBe("quorum_default");
    s = await app.snapshot();
    expect(s.world.currentEpisode).toBe(3);
    expect(s.episodes).toHaveLength(2);

    await expect(app.closeRoundAndGenerate({ roundId: SEED_ROUND })).rejects.toThrow(/uzavřené/);

    if (!ffmpeg) return; // celá produkce renderuje video → potřebuje FFmpeg (viz tests/visual.test.ts)
    const report = await app.produceEpisode("ep-002"); // = run-pipeline ep-002
    expect(report.ok).toBe(true);
    expect(report.episodes[0]).toMatchObject({ episodeId: "ep-002", before: "script_ready", after: "awaiting_approval" });
    const produced = await app.getEpisode("ep-002");
    expect(produced.production.steps.map((st) => st.stage)).toEqual(["audio", "visual", "render", "qa_video", "package", "qa_package"]);
    expect(produced.audio?.provider).toBe("mock"); // audio i video se vygenerovaly automaticky před balíčkem
    for (const f of ["audio-manifest.json", "visual-plan.json", "subtitles.srt", "episode.mp4", "publish/package.json", "publish/description.txt"]) {
      expect(existsSync(path.join(dir, "output", "episodes", "ep-002", f)), f).toBe(true);
    }
  });

  it("výsledek closeVotingRound jde přímo do generátoru scénáře", async () => {
    const seen: unknown[] = [];
    const spy: ScriptGenerator = {
      mode: "template",
      generate: async (input) => {
        seen.push(input);
        return new TemplateScriptGenerator().generate(input);
      },
    };
    const { app } = await createTestApp({ generator: spy });
    const r = await app.closeRoundAndGenerate();
    expect(seen).toHaveLength(1);
    const input = seen[0] as { evaluation: unknown; world: { activeRoundId: string | null; decisionHistory: unknown[] } };
    expect(input.evaluation).toEqual(r.evaluation);
    expect(input.world.decisionHistory).toHaveLength(r.world.decisionHistory.length); // svět už po rozhodnutí
    expect(r.episode.basedOn).toMatchObject({ outcome: "fallback", appliedLabel: "Ivan zůstane za slib a guláš" });
  });

  it("automatické uzavření: nic nedělá před termínem, po termínu kolo uzavře", async () => {
    const { app, clock } = await createTestApp();
    expect(await app.closeExpiredRound()).toBeNull();
    clock.now += 49 * 3_600_000;
    const r = await app.closeExpiredRound();
    expect(r?.closedRound.id).toBe(SEED_ROUND);
    expect(r?.episode.id).toBe("ep-002");
    expect(Date.parse(r!.nextRound.closesAt)).toBeGreaterThan(clock.now);
  });
});
