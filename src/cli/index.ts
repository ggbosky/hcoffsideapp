import { ZodError, z } from "zod";
import { SeriesApp } from "../app";
import type { EpisodeScript, RoundEvaluation } from "../domain";
import type { EpisodeVisualPlan } from "../visual";
import { formatEpisodeMarkdown } from "../script-generator";
import { AppError } from "../shared/errors";
import type { CloseVotingRoundResult } from "../voting";

const HELP = `HC Offside – CLI

Použití: npm run cli -- <příkaz> [argumenty]

  status                          Kasa, milníky, aktivní kolo (průběžné výsledky + náhled vyhodnocení)
  characters                      Seznam postav
  vote <userId> <A|B> [boost]     Odevzdá hlas (boost = body z konta navíc → váha i příspěvek do kasy)
  interact <userId> <typ> [text]  Interakce: like | comment | share | follow (dle config/economy.json)
  simulate [počet]                Náhodné hlasy fiktivních fanoušků (výchozí 10)
  close                           Uzavře aktivní kolo, vyhodnotí ho, vygeneruje díl a založí další kolo
  tick                            Totéž, ale jen pokud aktivnímu kolu vypršel čas (pro cron)
  show [episodeId]                Vypíše scénář dílu (výchozí poslední) jako Markdown
  audio [episodeId]               Vygeneruje audio pro epizodu (TTS → stopáž → časová osa → audio-manifest.json)
  plan [episodeId]                Vizuální plán dílu: segmenty, kamera, kdo mluví, tabule, titulky (bez renderu)
  video [episodeId] [--preview] [--seconds N] [--from S]
                                  Vygeneruje vizuály a vyrenderuje video (episode.mp4); --preview = rychlý
                                  náhled v nižším rozlišení, jen prvních N s (výchozí 15)
  produce [episodeId]             Celá produkce: audio → vizuály a video → publikace (chybějící kroky doplní)
  reset                           Obnoví běhová data ze seed dat
`;

const bar = (value: number, max: number, width = 24) => {
  const filled = max > 0 ? Math.max(0, Math.min(width, Math.round((value / max) * width))) : 0;
  return "█".repeat(filled) + "░".repeat(width - filled);
};

function formatTimeLeft(closesAt: string): string {
  const ms = Date.parse(closesAt) - Date.now();
  if (ms <= 0) return "čas vypršel – čeká na uzavření";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  return `zbývá ${h} h ${m} min`;
}

function printEvaluation(ev: RoundEvaluation, currency: string, title: string) {
  const icon = ev.outcome === "funded" ? "✅ SPLNĚNO" : "🛠  NOUZOVÉ ŘEŠENÍ";
  console.log(`\n${title}: vítěz ${ev.winnerOptionId} → ${icon}: „${ev.applied.label}“`);
  console.log(`   Kasa ${ev.balanceBefore} → ${ev.balanceAfter} ${currency} (cena ${ev.cost}, zaplaceno ${ev.spent}${ev.shortfall ? `, chybí ${ev.shortfall}` : ""})`);
  console.log(`   ${ev.note}`);
}

function printCloseResult(r: CloseVotingRoundResult, currency: string) {
  printEvaluation(r.evaluation, currency, `✔ Kolo ${r.closedRound.id} uzavřeno`);
  for (const m of r.reachedMilestones) console.log(`🏆 Odemčeno: ${m.title}`);
  if (r.episode) {
    const ep = r.episode;
    console.log(`🎬 ${ep.id}: ${ep.title} (${ep.scenes.length} scén, ~${Math.round(ep.estimatedDurationSec)} s, ${ep.generatedBy.mode})`);
    if (ep.generatedBy.note) console.log(`   ⚠ ${ep.generatedBy.note}`);
    for (const w of ep.qa.warnings) console.log(`   ⚠ ${w}`);
  }
  console.log(`🗳  Nové kolo ${r.nextRound.id}: ${r.nextRound.question} (do ${r.nextRound.closesAt})`);
  if (r.episode) console.log(`   Scénář: npm run cli -- show ${r.episode.id}`);
}

async function main(argv: string[]) {
  const [command = "help", ...args] = argv;
  if (command === "help" || command === "--help") return console.log(HELP);

  const app = new SeriesApp();
  await app.init();
  const currency = async () => (await app.ctx.repo.getWorld()).treasury.currency;

  switch (command) {
    case "status": {
      const s = await app.snapshot();
      const w = s.world;
      const cur = w.treasury.currency;
      console.log(`\n📺 ${w.series.title} – ${w.series.logline}`);
      console.log(`   Poslední díl: ${w.currentEpisode} | Generátor: ${s.generator.mode}${s.generator.model ? ` (${s.generator.model})` : ""}`);
      console.log(`\n💰 Kasa: ${w.treasury.balance} ${cur}   (celkem vybráno ${w.treasury.totalRaised}, utraceno ${w.treasury.totalSpent})`);
      for (const m of w.milestones) {
        const progress = m.threshold === null ? "odemyká se rozhodnutím" : `${bar(Math.min(w.treasury.totalRaised, m.threshold), m.threshold, 16)} ${m.threshold}`;
        console.log(`   ${m.reached ? "✅" : "⬜"} ${m.title.padEnd(28)} ${m.reached ? `odemčeno (${m.unlockedBy})` : progress}`);
      }
      const flags = Object.entries(w.flags);
      if (flags.length) console.log(`\n🚩 Příznaky: ${flags.map(([k, v]) => `${k}=${v}`).join(", ")}`);

      if (s.activeRound && s.preview) {
        const r = s.activeRound;
        const total = r.liveTally.reduce((a, t) => a + t.weight, 0);
        console.log(`\n🗳  Kolo ${r.id} (pro díl ${r.forEpisode}) – ${formatTimeLeft(r.closesAt)}`);
        console.log(`   ${r.question}`);
        for (const o of r.options) {
          const t = r.liveTally.find((x) => x.optionId === o.id)!;
          const affordable = w.treasury.balance >= o.cost ? "✔" : `chybí ${o.cost - w.treasury.balance}`;
          console.log(`   ${o.id}) ${o.label.padEnd(34)} ${bar(t.weight, Math.max(total, 1), 16)} ${String(t.weight).padStart(3)} b. (${t.votes} hl.)  cena ${o.cost} ${cur} [${affordable}]`);
          if (o.cost > 0) console.log(`      nouzově: ${o.fallback.label}`);
        }
        const byType = Object.entries(s.preview.pointsByType).map(([k, v]) => `${k} ${v}`).join(", ");
        console.log(`   Body v kole: ${s.preview.roundPoints} ${cur}${byType ? ` (${byType})` : ""} · kvórum ${total}/${r.rules.quorumWeight}`);
        printEvaluation(s.preview, cur, "🔮 Kdyby se kolo uzavřelo teď");
      } else {
        console.log("\n🗳  Žádné otevřené hlasování.");
      }
      if (s.episodes.length) {
        console.log("\n🎬 Díly:");
        for (const e of s.episodes) {
          const audio = e.audio ? `🎙 ${clock(e.audio.totalDurationSeconds)}${e.audio.silent ? " mock" : ""}` : "🎙 bez audia";
          const video = e.video?.full ? `🎬 ${e.video.full.width}×${e.video.full.height}` : e.video?.preview ? "🎬 jen náhled" : "🎬 bez videa";
          console.log(`   ${e.id}  ${e.title}  [${e.generatedBy.mode}, ${e.production.status}, ${audio}, ${video}]`);
        }
      }
      if (w.decisionHistory.length) {
        console.log("\n📜 Historie rozhodnutí:");
        for (const d of w.decisionHistory) {
          console.log(`   díl ${d.episode}: ${d.winningOptionId} ${d.winningLabel} → ${d.outcome === "funded" ? "splněno" : `nouzově: ${d.appliedLabel}`} (zaplaceno ${d.spent}/${d.cost})`);
        }
      }
      console.log("");
      return;
    }

    case "characters": {
      for (const c of await app.getCharacters()) {
        console.log(`- ${c.id.padEnd(16)} ${c.name}${c.nickname ? ` „${c.nickname}“` : ""} – ${c.role} [${c.status}${c.canSpeak ? "" : ", nemluví"}]`);
      }
      return;
    }

    case "vote": {
      const [voterId, optionId, boost] = args;
      if (!voterId || !optionId) throw new AppError("Použití: vote <userId> <A|B> [boost]");
      const r = await app.castVote(await activeRoundId(app), { voterId, optionId: optionId.toUpperCase(), boost: Number(boost ?? 0) });
      console.log(`✔ Hlas od „${r.voter.displayName}“ pro ${r.vote.optionId} (váha ${r.vote.weight}). Konto: ${r.voter.points} b. Kasa: ${r.treasuryBalance}.`);
      for (const m of r.reachedMilestones) console.log(`🏆 Odemčeno: ${m.title}`);
      return;
    }

    case "interact": {
      const [userId, type, ...note] = args;
      if (!userId || !type) throw new AppError("Použití: interact <userId> <like|comment|share|follow> [text]");
      const r = await app.recordInteraction(await activeRoundId(app), { userId, type, note: note.join(" ") || undefined });
      console.log(`✔ ${type} od „${userId}“: +${r.contribution.points} do kasy (${r.treasuryBalance}).`);
      for (const m of r.reachedMilestones) console.log(`🏆 Odemčeno: ${m.title}`);
      return;
    }

    case "simulate": {
      const round = await app.simulateVotes(await activeRoundId(app), Number(args[0] ?? 10));
      console.log(`✔ Hlasy: ${round.liveTally.map((t) => `${t.optionId}=${t.weight} b.`).join(", ")}`);
      return;
    }

    case "close":
    case "generate": {
      console.log(`⏳ Uzavírám kolo a generuji díl (${app.generator.mode})…`);
      printCloseResult(await app.closeRoundAndGenerate({ roundId: args[0] }), await currency());
      return;
    }

    case "tick": {
      const r = await app.closeExpiredRound();
      if (r) printCloseResult(r, await currency());
      else console.log("Nic k uzavření – aktivní kolo ještě běží (nebo žádné není).");
      return;
    }

    case "show": {
      const ep = args[0] ? await app.getEpisode(args[0]) : (await app.listEpisodes()).at(-1);
      if (!ep) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      console.log(formatEpisodeMarkdown(ep, await app.ctx.repo.getWorld(), await app.getCharacters()));
      return;
    }

    case "audio": {
      const id = args[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      const mode = app.tts.silent ? "mock – tiché klipy" : `${app.tts.name}, ${app.config.audio.tts.elevenlabs.modelId}`;
      console.log(`🎙  Namlouvám ${id} (${mode})…`);
      let last = -1;
      const ep = await app.generateEpisodeAudio(id, {
        onProgress: (done, total) => {
          const pct = Math.floor((done / total) * 10);
          if (pct !== last && process.stdout.isTTY) process.stdout.write(`\r   ${bar(done, total, 20)} ${done}/${total} klipů`);
          last = pct;
        },
      });
      if (process.stdout.isTTY) process.stdout.write("\n");
      printAudio(ep);
      return;
    }

    case "plan": {
      const id = args.find((a) => !a.startsWith("--")) ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      printPlan(await app.planEpisodeVisuals(id));
      return;
    }

    case "video": {
      const flag = (name: string) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
      };
      const positional = args.filter((a, i) => !a.startsWith("--") && !["--seconds", "--from"].includes(args[i - 1] ?? ""));
      const id = positional[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      const preview = args.includes("--preview");
      const seconds = flag("--seconds") ? Number(flag("--seconds")) : undefined;
      const from = flag("--from") ? Number(flag("--from")) : undefined;
      const check = await app.renderer.check();
      console.log(`🎬 ${preview ? "Rychlý náhled" : "Render"} ${id} – ${check.detail}`);
      let lastLine = "";
      const ep = await app.renderEpisodeVideo(id, {
        preview,
        seconds,
        from,
        onProgress: (f, stage) => {
          const line = `   ${bar(f, 1, 24)} ${String(Math.round(f * 100)).padStart(3)} %  ${stage}`.padEnd(90).slice(0, 90);
          if (line !== lastLine && process.stdout.isTTY) process.stdout.write(`\r${line}`);
          lastLine = line;
        },
      });
      if (process.stdout.isTTY) process.stdout.write("\n");
      printVideo(ep, preview);
      return;
    }

    case "produce": {
      const id = args[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      const ep = await app.produceEpisode(id);
      console.log(`✔ Postprodukce ${ep.id}: ${ep.production.status}`);
      for (const s of ep.production.steps) console.log(`  ${s.stage.padEnd(8)} ${s.provider.padEnd(6)} ${s.status.padEnd(8)} ${s.note}`);
      return;
    }

    case "reset": {
      await app.reset();
      console.log("✔ Data obnovena ze seed dat.");
      return;
    }

    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

const clock = (sec: number) => {
  const ms = Math.round(sec * 1000);
  return `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}.${String(ms % 1000).padStart(3, "0")}`;
};

function printAudio(ep: EpisodeScript) {
  const a = ep.audio!;
  const pct = Math.round((a.totalDurationSeconds / a.targetDurationSeconds) * 100);
  console.log(`✔ Audio ${ep.id} „${ep.title}“ – ${a.provider}${a.silent ? " (tiché klipy)" : ""}, ${a.sampleRate} Hz`);
  console.log(`   Stopáž ${clock(a.totalDurationSeconds)} / cíl ${clock(a.targetDurationSeconds)}  ${bar(a.totalDurationSeconds, a.targetDurationSeconds, 20)} ${pct} %`);
  console.log(`   Repliky: ${a.lines} (z cache ${a.cachedLines}), pauza mezi replikami ${a.pauseBetweenLinesSec} s`);
  for (const n of a.narration) console.log(`   🎤 ${n.kind === "intro" ? "úvod " : "výzva"}  ${clock(n.startTimeSeconds)}  ${n.durationSeconds.toFixed(2)} s  „${n.text}“`);
  console.log("");
  console.log("   scéna  začátek     délka    záběry  repliky  stopa");
  for (const s of ep.scenes) {
    const lines = s.shots.reduce((n, sh) => n + sh.dialogue.filter((d) => d.audioFilePath).length, 0);
    console.log(
      `   ${String(s.sceneNumber).padStart(5)}  ${clock(s.startTimeSeconds ?? 0).padStart(9)}  ${(s.durationSeconds ?? 0).toFixed(2).padStart(7)} s  ${String(s.shots.length).padStart(6)}  ${String(lines).padStart(7)}  ${s.audioFilePath ?? "–"}`,
    );
  }
  console.log(`\n   Manifest: ${a.manifestPath}${a.fullMixPath ? `\n   Celá stopa: ${a.fullMixPath}` : ""}`);
  for (const w of a.warnings) console.log(`   ⚠ ${w}`);
}

function printPlan(plan: EpisodeVisualPlan) {
  console.log(`🎨 Vizuální plán ${plan.episodeId} „${plan.title}“ – ${clock(plan.totalDurationSeconds)}, ${plan.segments.length} segmentů\n`);
  console.log("   segment       začátek     délka  kamera      stavy  titulky  tabule");
  for (const s of plan.segments) {
    console.log(
      `   ${s.id.padEnd(12)}  ${clock(s.startTimeSeconds).padStart(9)}  ${s.durationSeconds.toFixed(2).padStart(6)} s  ${s.camera.type.padEnd(10)}  ${String(s.states.length).padStart(5)}  ${String(s.subtitles.length).padStart(7)}  ${s.boards.map((b) => b.kind).join(", ") || "–"}`,
    );
    for (const st of s.states) {
      if (!st.characters.length) continue;
      const who = st.characters.map((c) => `${c.speaking ? "🗣 " : ""}${c.name} (${c.position}, ${c.expression})`).join("  ");
      console.log(`      ${clock(st.start)}–${clock(st.end)}  ${st.framing.padEnd(17)} ${who}`);
    }
  }
  for (const w of plan.warnings) console.log(`   ⚠ ${w}`);
}

function printVideo(ep: EpisodeScript, preview: boolean) {
  const v = ep.video!;
  const r = (preview ? v.preview : v.full)!;
  console.log(`✔ ${preview ? "Náhled" : "Video"} ${ep.id}: ${r.path}`);
  console.log(`   ${r.width}×${r.height} @ ${r.fps} fps · ${clock(r.durationSeconds)} (od ${clock(r.fromSeconds)}) · ${(r.sizeBytes / 1_048_576).toFixed(1)} MB · render ${r.elapsedSeconds} s`);
  console.log(`   Plán: ${v.segments} segmentů, ${v.states} vizuálních stavů, ${v.boards} tabulí, ${v.subtitles} titulků → ${v.planPath}`);
  console.log(`   Obrázky: ${v.assets.library}× knihovna, ${v.assets.generated}× vygenerováno, ${v.assets.placeholder}× zástupný`);
  if (v.subtitlesPath) console.log(`   Titulky: ${v.subtitlesPath}`);
  if (v.storyboard.length) console.log(`   Storyboard: ${v.storyboard.length} snímků (${v.storyboard[0]!.path.replace(/[^/]+$/, "")})`);
  for (const w of v.warnings) console.log(`   ⚠ ${w}`);
}

async function activeRoundId(app: SeriesApp): Promise<string> {
  const world = await app.ctx.repo.getWorld();
  if (!world.activeRoundId) throw new AppError("Žádné aktivní hlasování.");
  return world.activeRoundId;
}

main(process.argv.slice(2)).catch((err) => {
  if (err instanceof AppError) console.error(`✖ ${err.message}`);
  else if (err instanceof ZodError) console.error(`✖ Neplatný vstup:\n${z.prettifyError(err)}`);
  else console.error(err);
  process.exitCode = 1;
});
