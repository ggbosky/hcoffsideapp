import { SeriesApp } from "../app";
import { formatEpisodeMarkdown } from "../script-generator";
import { AppError } from "../shared/errors";
import { ZodError, z } from "zod";

const HELP = `HC Offside – CLI

Použití: npm run cli -- <příkaz> [argumenty]

  status                         Přehled světa, kasy, milníků a aktivního hlasování
  characters                     Seznam postav
  vote <voterId> <A|B> [boost]   Odevzdá hlas (boost = body navíc ze svého konta)
  simulate [počet]               Náhodné hlasy fiktivních fanoušků (výchozí 10)
  close                          Uzavře a vyhodnotí aktivní kolo
  generate [roundId]             Vygeneruje další díl (uzavře aktivní kolo, otevře nové)
  show [episodeId]               Vypíše scénář dílu (výchozí poslední) jako Markdown
  produce [episodeId]            Spustí postprodukční stuby (audio/visual/render/publish)
  reset                          Obnoví běhová data ze seed dat
`;

const bar = (value: number, max: number, width = 24) => {
  const filled = max > 0 ? Math.round((value / max) * width) : 0;
  return "█".repeat(filled) + "░".repeat(width - filled);
};

async function main(argv: string[]) {
  const [command = "help", ...args] = argv;
  if (command === "help" || command === "--help") return console.log(HELP);

  const app = new SeriesApp();
  await app.init();

  switch (command) {
    case "status": {
      const s = await app.snapshot();
      const w = s.world;
      console.log(`\n📺 ${w.series.title} – ${w.series.logline}`);
      console.log(`   Poslední díl: ${w.currentEpisode} | Generátor: ${s.generator.mode}${s.generator.model ? ` (${s.generator.model})` : ""}`);
      console.log(`\n💰 Kasa: ${w.treasury.balance} ${w.treasury.currency}`);
      for (const m of w.milestones) {
        console.log(`   ${m.reached ? "✅" : "⬜"} ${m.title.padEnd(28)} ${bar(Math.min(w.treasury.balance, m.threshold), m.threshold, 16)} ${m.threshold}`);
      }
      const flags = Object.entries(w.flags);
      if (flags.length) console.log(`\n🚩 Příznaky: ${flags.map(([k, v]) => `${k}=${v}`).join(", ")}`);
      if (s.activeRound) {
        const r = s.activeRound;
        const total = r.liveTally.reduce((a, t) => a + t.weight, 0);
        console.log(`\n🗳  Kolo ${r.id} (pro díl ${r.forEpisode}) – ${r.question}`);
        for (const o of r.options) {
          const t = r.liveTally.find((x) => x.optionId === o.id)!;
          console.log(`   ${o.id}) ${o.label.padEnd(36)} ${bar(t.weight, Math.max(total, 1))} ${t.weight} b. (${t.votes} hl.)`);
        }
        console.log(`   Kvórum: ${total}/${r.rules.quorumWeight}, nouzové řešení: ${r.rules.fallbackOptionId}`);
      } else {
        console.log("\n🗳  Žádné aktivní hlasování.");
      }
      if (s.episodes.length) {
        console.log("\n🎬 Díly:");
        for (const e of s.episodes) console.log(`   ${e.id}  ${e.title}  [${e.generatedBy.mode}, ${e.production.status}]`);
      }
      if (w.decisionHistory.length) {
        console.log("\n📜 Historie rozhodnutí:");
        for (const d of w.decisionHistory) console.log(`   díl ${d.episode}: ${d.question} → ${d.winningOptionId} ${d.winningLabel} (${d.method})`);
      }
      console.log("");
      return;
    }

    case "characters": {
      for (const c of await app.getCharacters()) {
        console.log(`- ${c.id.padEnd(16)} ${c.name}${c.nickname ? ` „${c.nickname}“` : ""} – ${c.role} [${c.status}${c.canSpeak ? "" : ", nemluví"}]`);
        console.log(`  ${c.personality.join(", ")}`);
      }
      return;
    }

    case "vote": {
      const [voterId, optionId, boost] = args;
      if (!voterId || !optionId) throw new AppError("Použití: vote <voterId> <A|B> [boost]");
      const roundId = await activeRoundId(app);
      const r = await app.castVote(roundId, { voterId, optionId: optionId.toUpperCase(), boost: Number(boost ?? 0) });
      console.log(`✔ Hlas od „${r.voter.displayName}“ pro ${r.vote.optionId} s váhou ${r.vote.weight}. Zůstatek bodů: ${r.voter.points}.`);
      for (const m of r.reachedMilestones) console.log(`🏆 Milník dosažen: ${m.title}`);
      return;
    }

    case "simulate": {
      const round = await app.simulateVotes(await activeRoundId(app), Number(args[0] ?? 10));
      console.log(`✔ Hlasy: ${round.liveTally.map((t) => `${t.optionId}=${t.weight} b.`).join(", ")}`);
      return;
    }

    case "close": {
      const { round, reachedMilestones } = await app.closeRound(await activeRoundId(app));
      console.log(`✔ Kolo uzavřeno. ${round.result!.note}`);
      for (const m of reachedMilestones) console.log(`🏆 Milník dosažen: ${m.title}`);
      return;
    }

    case "generate": {
      console.log(`⏳ Generuji díl (${app.generator.mode})…`);
      const { episode, nextRound } = await app.generateNextEpisode({ roundId: args[0] });
      console.log(`✔ ${episode.id}: ${episode.title} (${episode.scenes.length} scén, ~${Math.round(episode.estimatedDurationSec)} s, ${episode.generatedBy.mode})`);
      if (episode.generatedBy.note) console.log(`  ⚠ ${episode.generatedBy.note}`);
      for (const w of episode.qa.warnings) console.log(`  ⚠ ${w}`);
      console.log(`✔ Otevřeno nové hlasování ${nextRound.id}: ${nextRound.question}`);
      console.log(`  Zobraz scénář: npm run cli -- show ${episode.id}`);
      return;
    }

    case "show": {
      const ep = args[0] ? await app.getEpisode(args[0]) : (await app.listEpisodes()).at(-1);
      if (!ep) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- generate");
      console.log(formatEpisodeMarkdown(ep, await app.ctx.repo.getWorld(), await app.getCharacters()));
      return;
    }

    case "produce": {
      const id = args[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      const ep = await app.produceEpisode(id);
      console.log(`✔ Postprodukce ${ep.id}: ${ep.production.status}`);
      for (const s of ep.production.steps) console.log(`  ${s.stage.padEnd(8)} ${s.provider.padEnd(6)} ${s.status.padEnd(8)} ${s.note}${s.outputRef ? `\n           → ${s.outputRef}` : ""}`);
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

async function activeRoundId(app: SeriesApp): Promise<string> {
  const world = await app.ctx.repo.getWorld();
  if (!world.activeRoundId) throw new AppError("Žádné aktivní hlasování. Vygeneruj další díl: npm run cli -- generate");
  return world.activeRoundId;
}

main(process.argv.slice(2)).catch((err) => {
  if (err instanceof AppError) console.error(`✖ ${err.message}`);
  else if (err instanceof ZodError) console.error(`✖ Neplatný vstup:\n${z.prettifyError(err)}`);
  else console.error(err);
  process.exitCode = 1;
});
