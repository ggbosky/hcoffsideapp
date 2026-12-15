import { appendFile } from "node:fs/promises";
import { ZodError, z } from "zod";
import { SeriesApp, type PipelineStatus } from "../app";
import { FORCEABLE_STEPS, formatRunReport, type ForceableStep, type PipelineView, type RunReport } from "../automation";
import { PipelineStageSchema, type EpisodeScript, type RoundEvaluation } from "../domain";
import { formatChapters, type PublicationPackage } from "../publisher";
import type { EpisodeClip } from "../clips";
import { parseManualArgs, WebhookOrFileProvider, type IngestionResult } from "../ingestion";
import { formatPacingReport, type PacingReport } from "../pacing";
import { formatEpisodeReport } from "../reporting";
import { formatBudgetStatus } from "../budget";
import { formatGateResults } from "../quality-gate";
import { formatDiff, formatSnapshotList } from "../snapshots";
import { formatCommunityList, type CreateEventInput } from "../community-events";
import { CHALLENGE_METRICS, PollFieldSchema, type ChallengeMetric } from "../domain";
import { ASPECT_RATIOS, AspectRatioSchema, EPISODE_FORMATS, EpisodeFormatSchema, FORMAT_LABEL, episodeFormat, type AspectRatio, type EpisodeFormat } from "../domain";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import type { EpisodeVisualPlan } from "../visual";
import { formatEpisodeMarkdown } from "../script-generator";
import { AppError } from "../shared/errors";
import type { CloseVotingRoundResult } from "../voting";
import { DISTRIBUTION_STATUSES, PLATFORM_IDS, STATUS_LABEL, formatLocal, type DistributionEntry, type DistributionStatus, type PlatformId } from "../distribution";

const HELP = `HC Offside – CLI

Použití: npm run cli -- <příkaz> [argumenty]

  status                          Kasa, milníky, aktivní kolo (průběžné výsledky + náhled vyhodnocení)
  characters                      Seznam postav
  vote <userId> <A|B> [boost]     Odevzdá hlas (boost = body z konta navíc → váha i příspěvek do kasy)
  interact <userId> <typ> [text]  Interakce: like | comment | share | follow (dle config/economy.json)
  simulate [počet]                Náhodné hlasy fiktivních fanoušků (výchozí 10)
  close [--mode full_episode|daily_short]
                                  Uzavře aktivní kolo, vyhodnotí ho, vygeneruje díl a založí další kolo;
                                  --mode = hlavní ~8min díl (16:9) nebo krátký denní díl 45–75 s (9:16),
                                  bez --mode podle config/production.json › formats.default
  tick [--mode …]                 Totéž, ale jen pokud aktivnímu kolu vypršel čas (pro cron)
  show [episodeId]                Vypíše scénář dílu (výchozí poslední) jako Markdown
  audio [episodeId]               Vygeneruje audio pro epizodu (hlasy → časová osa → hudba + efekty → episode-mix.wav)
  voices [status|install]         Offline české hlasy zdarma (Piper, ≈ 90 MB do tools/piper); bez nich jsou repliky tiché
  plan [episodeId] [--format 16:9|9:16]
                                  Vizuální plán dílu: segmenty, kamera, kdo mluví, tabule, titulky (bez renderu)
  video [episodeId] [--preview] [--seconds N] [--from S] [--format 16:9|9:16]
                                  Vygeneruje vizuály a vyrenderuje video (episode.mp4); --preview = rychlý
                                  náhled v nižším rozlišení, jen prvních N s (výchozí 15). --format = poměr
                                  stran; jiný než hlavní poměr formátu dílu → varianta episode-9x16.mp4
                                  (např. svislá upoutávka k hlavnímu dílu) vedle hlavního videa

Automatizace a publikace (krok 5) – výchozí DRY_RUN=true: nic se nenahrává
  pipeline [episodeId]            Stav pipeline: fáze dílů, kroky, pokusy, chyby, schválení, publikace
  run-pipeline [episodeId] [--until fáze] [--force audio,video,package,publish] [--full]
               [--close | --close-now | --no-close] [--retry] [--dry-run]
                                  Posune díly tak daleko, jak to jde bez člověka: (uzavření prošlého kola)
                                  → audio → video → balíček → ⏸ schválení → publikace. Hotové kroky
                                  přeskočí, selhaný zopakuje. --full = přegenerovat audio, video i balíček.
                                  Výchozí: uzavře kolo jen po termínu (--close); bez id všechny díly.
  package [episodeId]             Připraví publikační balíček: název, popis, kapitoly, tagy, sociální sítě,
                                  klipy, náhledový obrázek, report kvality (OUTPUT_DIR/episodes/<id>/publish)
  approve <episodeId> [--by jméno] [--note text]
                                  Schválí aktuální balíček k publikaci
  reject <episodeId> --note text  Zamítne balíček (po úpravě se připraví a schvaluje znovu)
  publish [episodeId] [--dry-run] Publikuje přes adaptér (DRY_RUN=true → DryRunPublisher, jen účtenka)
  retry [episodeId]               Zopakuje selhaný krok (i po vyčerpání automatických pokusů) a pokračuje
  produce [episodeId]             Zkratka pro run-pipeline <episodeId>

Kvalita, klipy, hlasy z reálného světa a přehled (krok 6)
  pacing [episodeId] [--fix] [--json]
                                  Kontrola tempa a délky (cíl ~8 min): dlouhé repliky, statická místa,
                                  monology, chybějící střih/akce. --fix = automaticky rozdělí dlouhé repliky
                                  a záběry (u dílu s audiem/videem je zahodí – pipeline je vytvoří znovu)
  clips [episodeId] [--plan] [--force]
                                  Vyřízne 2–4 krátké klipy (humor, zvrat, hlasovací výzva) z episode.mp4:
                                  16:9 + 9:16, titulky SRT/VTT, popisek → OUTPUT_DIR/episodes/<id>/clips
                                  --plan = jen výběr bez řezání (funguje i bez videa)
  ingest --file soubor.json | --url https://… [--source youtube] [--round round-002]
                                  Import hlasů/interakcí (export ze sítě, vlastní web/API) → body do kasy
  ingest-manual <zdroj> [klíč=číslo …] [--delta] [--round id] [--note text]
                                  Ruční zadání souhrnů za kolo, např.: ingest-manual instagram like=120
                                  comment=14 share=3 A=30 B=12  (písmena = hlasy; výchozí = součty za kolo,
                                  --delta = přírůstek)
  sources [roundId]               Externí zdroje a jejich součty v kole
  report [episodeId] [--json]     Přehled dílu: náklady (odhad × skutečnost), časy kroků, hlasování,
                                  milníky, tempo, klipy → OUTPUT_DIR/episodes/<id>/report.md

Provoz a odolnost (krok 7) – APP_ENV=dev|test|staging|prod, config/operations.json
  env                             Prostředí běhu: složky dat a výstupů, placená API, živá publikace, pojistky
  budget [--json]                 Rozpočet: útrata dnes / na díl vs. stropy, poslední rozhodnutí (fallback/stop)
  snapshot [--note text]          Ruční záloha stavu světa (svět, postavy, kasa, kola, díly, běhy)
  snapshots                       Seznam záloh (automatické: před uzavřením kola, úpravou tempa, resetem…)
  rollback <id|latest|previous> [--yes] [--force]
                                  Návrat na zálohu. Bez --yes jen ukáže, co by se změnilo; před návratem se
                                  uloží bezpečnostní záloha. --force = i když se dotkne naostro zveřejněného dílu
  gate [episodeId]                Znovu spustí kontrolu kvality (video + balíček) nad hotovými soubory
  reset [--force]                 Obnoví běhová data ze seed dat (předtím záloha; v prod jen s --force)

Komunita, katalog nápadů a analytika (krok 8) – config/community.json, config/story-library.json
  community                       Komunitní události (výzvy, hlasování o detailech, zápasy, milníky, nápady)
                                  a co z nich půjde do příštího dílu
  community poll "<název>" "<možnost>" "<možnost>" … [--field text|character|location|match|custom]
                 [--question text] [--hours N] [--min-votes N] [--no-suggestions] [--priority 1-3]
                                  Hlasování o detailu (heslo/nápis, výběr postavy, místo, soupeř…)
  community challenge "<název>" --metric share|like|comment|follow|votes|points|interactions
                 --target N --reward "co se stane" [--hours N]
                                  Komunitní výzva (např. 50 sdílení → nové dresy)
  community match "<název>" ["popis"] [--options "A" "B" …]
                                  Speciální zápas (volitelně s hlasováním o detailu, např. soupeři)
  community milestone "<název>" ["popis"] --milestone <id> | --total N
                                  Speciální událost při dosažení milníku kasy
  community idea "<nápad>" ["popis"] [--by přezdívka] [--platform youtube]
                                  Nápad diváka (čeká na schválení)
  community approve|reject <id> [--by jméno] [--note text]
  community vote <id> <userId> <možnost|číslo>
  community suggest <id> <userId> "<návrh>"
  community close <id> [--force]  Uzavře hlasování o detailu (--force i pod minimem hlasů)
  library                         Co z katalogu nápadů dostane příští díl (a čemu se vyhnout)
  analytics [--json] [--save]     Analytika: zapojení podle voleb, splnění vs. nouzová řešení, délky videí,
                                  časy pipeline, ruční zásahy, komunita (--save → OUTPUT_DIR/analytics.md)

Formáty a vícekanálová distribuce (krok 9) – config/production.json › formats, config/distribution.json
  formats                         Režimy dílů (hlavní díl / krátký denní díl), cílové délky a poměry stran
  distribution [list] [--episode id] [--platform p] [--status s]
                                  Publikační kalendář: výstupy pro každou platformu a jejich stav
                                  (prepared / scheduled / published / skipped)
  distribution plan [episodeId]   Připraví výstupy pro platformy (texty, CTA, hashtagy → episodes/<id>/distribution)
  distribution schedule <id|episodeId> [--at ISO] [--platform p]
                                  Naplánuje výstup (bez --at nejbližší volný slot platformy)
  distribution publish <id> [--url URL]   Označí jako zveřejněné (DRY_RUN → jen účtenka)
  distribution skip <id> [--note důvod]   Výstup se na platformu nepošle
  distribution unschedule <id>    Zruší termín / vrátí vynechaný výstup mezi připravené
  distribution show <id>          Texty výstupu (název, popisek, CTA, hashtagy, připnutý komentář)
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
    console.log(`🎬 ${ep.id}: ${ep.title} (${FORMAT_LABEL[episodeFormat(ep)]}, ${ep.scenes.length} scén, ~${Math.round(ep.estimatedDurationSec)} s, ${ep.generatedBy.mode})`);
    if (ep.recap?.length) console.log(`   Rekapitulace: ${ep.recap.map((x) => `díl ${x.episode}`).join(", ")}`);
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
      const format = formatArg(args);
      console.log(`⏳ Uzavírám kolo a generuji ${format ? FORMAT_LABEL[format] : "díl"} (${app.generator.mode})…`);
      printCloseResult(await app.closeRoundAndGenerate({ roundId: positional(args, ["--mode"])[0], format, trigger: TRIGGER }), await currency());
      return;
    }

    case "tick": {
      const r = await app.closeExpiredRound({ format: formatArg(args), trigger: TRIGGER });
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
        trigger: TRIGGER,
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
      const id = positional(args, ["--format"])[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      printPlan(await app.planEpisodeVisuals(id, aspectArg(args)));
      return;
    }

    case "video": {
      const flag = (name: string) => {
        const i = args.indexOf(name);
        return i >= 0 ? args[i + 1] : undefined;
      };
      const positional = args.filter((a, i) => !a.startsWith("--") && !["--seconds", "--from", "--format"].includes(args[i - 1] ?? ""));
      const id = positional[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      const preview = args.includes("--preview");
      const seconds = flag("--seconds") ? Number(flag("--seconds")) : undefined;
      const from = flag("--from") ? Number(flag("--from")) : undefined;
      const format = aspectArg(args);
      const check = await app.renderer.check();
      console.log(`🎬 ${preview ? "Rychlý náhled" : "Render"} ${id}${format ? ` (${format})` : ""} – ${check.detail}`);
      let lastLine = "";
      const ep = await app.renderEpisodeVideo(id, {
        trigger: TRIGGER,
        preview,
        seconds,
        from,
        format,
        onProgress: (f, stage) => {
          const line = `   ${bar(f, 1, 24)} ${String(Math.round(f * 100)).padStart(3)} %  ${stage}`.padEnd(90).slice(0, 90);
          if (line !== lastLine && process.stdout.isTTY) process.stdout.write(`\r${line}`);
          lastLine = line;
        },
      });
      if (process.stdout.isTTY) process.stdout.write("\n");
      printVideo(ep, preview, format);
      return;
    }

    case "pipeline": {
      const id = positional(args)[0];
      if (id) {
        printView(await app.pipelineView(id), true);
        return;
      }
      printStatus(await app.pipelineStatus());
      return;
    }

    case "run-pipeline":
    case "produce": {
      const id = positional(args, ["--until", "--force"])[0];
      const untilArg = flag(args, "--until");
      const until = untilArg ? PipelineStageSchema.parse(untilArg) : undefined;
      const force = new Set<ForceableStep>();
      for (const f of (flag(args, "--force") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
        if (!FORCEABLE_STEPS.includes(f as ForceableStep)) throw new AppError(`--force: neznámý krok „${f}“ (povolené: ${FORCEABLE_STEPS.join(", ")}).`);
        force.add(f as ForceableStep);
      }
      if (args.includes("--full")) for (const f of ["audio", "video", "package"] as const) force.add(f);
      if (args.includes("--dry-run")) app.config.publish.dryRun = true;
      const closeNow = args.includes("--close-now");
      const closeExpired = !id && !args.includes("--no-close") && !closeNow;
      const pipe = await app.pipelineStatus();
      console.log(`▶ run-pipeline – ${pipe.mode === "dry-run" ? "DRY-RUN (nic se nenahrává)" : `ŽIVĚ → ${pipe.publisher.name}`}${id ? `, díl ${id}` : ""}${until ? `, do fáze ${until}` : ""}${force.size ? `, znovu: ${[...force].join(", ")}` : ""}`);
      const report = await app.runPipeline({ episodeId: id, until, force: [...force], closeExpired, closeNow, retry: args.includes("--retry"), trigger: TRIGGER });
      await finishRun(app, report);
      return;
    }

    case "retry": {
      const id = positional(args)[0];
      const report = await app.retryEpisode(id, { trigger: TRIGGER });
      await finishRun(app, report);
      return;
    }

    case "package": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      console.log(`📦 Připravuji publikační balíček ${id}…`);
      printPackage(await app.preparePublication(id, { trigger: TRIGGER }));
      printView(await app.pipelineView(id));
      return;
    }

    case "approve":
    case "reject": {
      const id = positional(args, ["--by", "--note"])[0];
      if (!id) throw new AppError(`Použití: ${command} <episodeId>${command === "approve" ? " [--by jméno]" : ""} [--note text]`);
      const note = flag(args, "--note") ?? null;
      if (command === "reject" && !note) throw new AppError("Zamítnutí potřebuje důvod: --note \"co opravit\"");
      const by = flag(args, "--by") ?? process.env.USER ?? "editor";
      const view = command === "approve" ? await app.approveEpisode(id, { by, note, trigger: TRIGGER }) : await app.rejectEpisode(id, { by, note, trigger: TRIGGER });
      console.log(command === "approve" ? `✔ ${id} schváleno (${by}).` : `✖ ${id} zamítnuto (${by}): ${note}`);
      printView(view);
      return;
    }

    case "publish": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      const forceDryRun = args.includes("--dry-run");
      const publisher = app.publisher({ forceDryRun });
      console.log(`🚀 Publikuji ${id} přes ${publisher.name}${publisher.dryRun ? " (dry-run – nic se nenahraje)" : " – ŽIVĚ"}…`);
      const { publication, view } = await app.publishEpisode(id, { forceDryRun, trigger: TRIGGER });
      console.log(`✔ ${publication.url ? `Zveřejněno: ${publication.url}` : `Účtenka: ${publication.receiptPath}`}`);
      if (publication.note) console.log(`   ${publication.note}`);
      printView(view);
      return;
    }

    case "pacing": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl. Spusť: npm run cli -- close");
      if (args.includes("--fix")) {
        const r = await app.fixPacing(id);
        console.log(`✂  Kontrola tempa --fix ${id}: skóre ${r.before.score} → ${r.after.score} (${r.before.status} → ${r.after.status})`);
        for (const c of r.changes.slice(0, 20)) console.log(`   · ${c}`);
        if (r.changes.length > 20) console.log(`   … a dalších ${r.changes.length - 20}`);
        if (r.resetProduction) console.log("   ⚠ Audio a video se zahodily (nové záběry = nová časová osa) – spusť: npm run cli -- run-pipeline " + id);
        printPacing(r.after);
        return;
      }
      const report = await app.checkPacing(id);
      if (args.includes("--json")) return console.log(JSON.stringify(report, null, 2));
      printPacing(report);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${formatPacingReport(report)}\n`).catch(() => undefined);
      if (report.status === "fail") process.exitCode = 1;
      return;
    }

    case "clips": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      if (args.includes("--plan")) {
        const plan = await app.planClips(id);
        console.log(`✂  Výběr klipů ${id} (${plan.measured ? "časy z audia" : "odhad časů"}, díl ${clock(plan.totalSec)}):`);
        printClips(plan.clips);
        for (const w of plan.warnings) console.log(`   ⚠ ${w}`);
        return;
      }
      console.log(`✂  Střih klipů ${id}…`);
      const m = await app.generateClips(id, { force: args.includes("--force") });
      console.log(`✔ ${m.clips.length} klipů${m.rendered ? "" : " (jen výběr a titulky – video chybí nebo je render vypnutý)"} → ${m.clips[0]?.file ? m.clips[0].file.replace(/[^/]+$/, "") : "clips/"}`);
      printClips(m.clips);
      for (const w of m.warnings) console.log(`   ⚠ ${w}`);
      return;
    }

    case "ingest": {
      const file = flag(args, "--file");
      const url = flag(args, "--url");
      if (!file === !url) throw new AppError("Použití: ingest --file data.json | --url https://… [--source youtube] [--round round-002]");
      const defaults = { source: flag(args, "--source"), roundId: flag(args, "--round") };
      const headers = process.env.INGEST_URL_TOKEN ? { authorization: `Bearer ${process.env.INGEST_URL_TOKEN}` } : undefined;
      const provider = file
        ? WebhookOrFileProvider.fromFile(file, defaults)
        : WebhookOrFileProvider.fromUrl(url!, defaults, { timeoutSec: app.config.production.ingestion.http.timeoutSec, headers });
      const results = await app.ingest(provider);
      for (const r of results) printIngest(r, await currency());
      return;
    }

    case "ingest-manual": {
      const [source, ...rest] = positional(args, ["--round", "--note", "--by"]);
      if (!source) throw new AppError("Použití: ingest-manual <zdroj> like=120 comment=14 A=30 B=12 [--delta] [--round id] [--note text]");
      const counts = parseManualArgs(rest);
      const r = await app.ingestManual({
        source,
        roundId: flag(args, "--round"),
        ...counts,
        mode: args.includes("--delta") ? "delta" : "cumulative",
        note: flag(args, "--note"),
        by: flag(args, "--by") ?? process.env.USER,
      });
      printIngest(r, await currency());
      return;
    }

    case "sources": {
      const roundId = positional(args)[0] ?? (await activeRoundId(app));
      const round = await app.getRound(roundId);
      const snap = await app.snapshot();
      console.log(`🌐 Externí zdroje – kolo ${round.id} (${round.status === "open" ? "otevřené" : "uzavřené"})`);
      console.log("   zdroj        druh     násobič  váha hlasu  strop bodů   hlasy  body  dávky");
      for (const s of snap.ingestion.sources) {
        const t = round.external?.find((e) => e.source === s.id);
        const votes = t ? Object.values(t.votes).reduce((a, b) => a + b, 0) : 0;
        console.log(
          `   ${s.label.padEnd(12)} ${s.kind.padEnd(8)} ${String(s.multiplier).padStart(7)}  ${String(s.voteWeight).padStart(10)}  ${String(s.maxPointsPerRound ?? "–").padStart(10)}  ${String(votes).padStart(6)}  ${String(t?.points ?? 0).padStart(4)}  ${String(t?.batches.length ?? 0).padStart(5)}`,
        );
      }
      console.log(`   Webhook POST /api/ingest/webhook: ${snap.ingestion.webhook ? "zapnutý" : "vypnutý (nastav INGEST_WEBHOOK_TOKEN)"}`);
      return;
    }

    case "report": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      const { report, path: file } = await app.writeEpisodeReport(id);
      if (args.includes("--json")) return console.log(JSON.stringify(report, null, 2));
      const md = formatEpisodeReport(report);
      console.log(md);
      console.log(`✔ Uloženo: ${file} (+ report.md)`);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`).catch(() => undefined);
      return;
    }

    case "reset": {
      await app.reset({ force: args.includes("--force"), trigger: TRIGGER });
      console.log("✔ Data obnovena ze seed dat (předchozí stav je v záloze: npm run cli -- snapshots).");
      return;
    }

    case "env": {
      const c = app.config;
      const e = c.environment;
      const yes = (b: boolean) => (b ? "ano" : "ne");
      console.log(`🌍 Prostředí: ${e.name} (${e.label})`);
      console.log(`   Data:      ${c.dataDir}`);
      console.log(`   Výstupy:   ${c.outputDir}`);
      console.log(`   Placená API: ${yes(e.paidApis)}${e.notes.length ? ` – vynuceno offline: ${e.notes.join(", ")}` : ""} · scénář ${app.generator.mode}, hlasy ${app.tts.name}`);
      console.log(`   Živá publikace: ${yes(e.allowLivePublish)} · teď ${c.publish.dryRun ? "DRY_RUN (nic se nenahrává)" : "NAOSTRO"}`);
      const b = c.operations.budget;
      console.log(`   Rozpočet: režim ${b.mode}, denně ${b.daily.totalUsd ?? "∞"} / na díl ${b.perEpisode.totalUsd ?? "∞"} ${c.production.costs.currency} (násobek profilu ${e.budgetScale})`);
      console.log(`   Zálohy: ${c.operations.snapshots.enabled ? `zapnuté, ponechat ${c.operations.snapshots.keep} automatických` : "VYPNUTÉ"} · kontrola kvality: ${c.operations.qualityGate.enforce}`);
      return;
    }

    case "voices": {
      const sub = args[0] ?? "status";
      if (sub === "install") {
        console.log(`⬇ Stahuji Piper + český hlas ${app.config.audio.tts.piper.model} do ${app.config.tts.piperDir} (≈ 90 MB)…`);
        await app.installVoices((m) => console.log(`   ${m}`));
      } else if (sub !== "status") throw new AppError("Použití: voices [status|install]");
      const v = app.voices();
      console.log(`🎙  Piper: ${v.installed ? "✔ nainstalovaný" : "✖ chybí"} (${v.dir})`);
      console.log(`   Program: ${v.executableFound ? "✔" : "✖"} ${v.executable}`);
      console.log(`   Hlas:    ${v.modelFound ? "✔" : "✖"} ${v.modelPath}`);
      console.log(`   Namlouvání teď: ${v.active}${v.active === "mock" && !v.installed ? " – spusť: npm run voices:install" : ""}`);
      return;
    }

    case "budget": {
      const status = await app.budgetStatus();
      if (args.includes("--json")) return console.log(JSON.stringify(status, null, 2));
      const md = formatBudgetStatus(status);
      console.log(md);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`).catch(() => undefined);
      return;
    }

    case "snapshot": {
      const m = await app.createSnapshot({ note: flag(args, "--note"), trigger: TRIGGER });
      console.log(`✔ Záloha ${m.id} – ${m.summary.episodes} dílů, kasa ${m.summary.treasury} ${m.summary.currency}, aktivní kolo ${m.summary.activeRoundId ?? "–"} (${(m.sizeBytes / 1024).toFixed(0)} kB)`);
      return;
    }

    case "snapshots": {
      console.log(formatSnapshotList(await app.listSnapshots()));
      return;
    }

    case "rollback": {
      const ref = positional(args)[0];
      if (!ref) throw new AppError("Zadej id zálohy, nebo latest / previous (seznam: npm run cli -- snapshots).");
      const cur = await currency();
      const { snapshot, diff } = await app.previewRollback(ref);
      console.log(`⏪ Záloha ${snapshot.id} (${snapshot.label}, ${snapshot.createdAt})${snapshot.note ? ` – ${snapshot.note}` : ""}`);
      for (const line of formatDiff(diff, cur)) console.log(`   ${line}`);
      if (diff.identical) return;
      if (!args.includes("--yes")) {
        console.log(`\nNic se nezměnilo. Pro návrat spusť: npm run cli -- rollback ${snapshot.id} --yes${diff.livePublished.length ? " --force" : ""}`);
        return;
      }
      const r = await app.rollback(snapshot.id, { force: args.includes("--force"), trigger: TRIGGER });
      console.log(`✔ Stav vrácen na ${r.snapshot.id}.${r.safety ? ` Předchozí stav uložen jako ${r.safety.id} (zpět: npm run cli -- rollback ${r.safety.id} --yes).` : ""}`);
      for (const m of r.movedOutputs) console.log(`   📦 Výstupy ${m.episodeId} přesunuty do ${m.to}`);
      if (r.extendedRound) console.log(`   🗳  Kolo ${r.extendedRound.id} mělo prošlý termín – nový konec ${r.extendedRound.closesAt}`);
      return;
    }

    case "gate": {
      const id = positional(args)[0] ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím žádný díl.");
      const r = await app.runQualityGate(id);
      console.log(formatGateResults(id, r));
      console.log(`✔ Uloženo: ${r.report}`);
      if (r.video?.status === "fail" || r.package?.status === "fail") process.exitCode = 1;
      return;
    }

    case "community":
      return communityCommand(app, args);

    case "formats": {
      const f = await app.formats();
      if (args.includes("--json")) return console.log(JSON.stringify(f, null, 2));
      console.log("🎬 Režimy dílů (config/production.json › formats)\n");
      for (const c of f.choices) {
        console.log(`  ${c.id.padEnd(13)} ${c.label.padEnd(22)} ${c.aspect.padEnd(5)} cíl ${formatSec(c.targetSec)} (${formatSec(c.minSec)}–${formatSec(c.maxSec)})`);
      }
      const rule = f.default === "auto" ? `auto – každý ${f.fullEvery}. díl hlavní, jinak krátký` : f.default;
      console.log(`\nVýchozí: ${rule}. Příští díl ${f.nextEpisode}: ${FORMAT_LABEL[f.nextFormat]} (změna: close --mode full_episode|daily_short).`);
      console.log("Variantu v druhém poměru stran vyrenderuje: video <id> --format 16:9|9:16");
      return;
    }

    case "distribution":
      return distributionCommand(app, args);

    case "library": {
      const p = await app.libraryPreview();
      const list = (title: string, items: { id: string; title: string; text: string; tags: string[] }[]) => {
        console.log(`${title}:`);
        for (const i of items) console.log(`  • ${i.title} [${i.tags.join(", ")}] – ${i.text}`);
        if (items.length === 0) console.log("  (nic)");
      };
      list("🎬 Nápady na scény", p.scenes);
      list("🌀 Zvraty", p.twists);
      list("🗳  Dilemata", p.dilemmas.map((d) => ({ ...d, text: `${d.question} (${d.options.map((o) => o.label).join(" / ")})` })));
      list("🛠  Nouzová řešení", p.fallbacks);
      console.log(`
Nedávno použité (generátor se jim vyhne): ${[...p.avoid.titles, ...p.avoid.tags.map((t) => `#${t}`)].join(", ") || "nic"}`);
      return;
    }

    case "analytics": {
      if (args.includes("--json")) return console.log(JSON.stringify(await app.analyticsReport(), null, 2));
      const md = await app.analyticsMarkdown();
      console.log(md);
      if (args.includes("--save")) {
        await mkdir(app.config.outputDir, { recursive: true });
        const file = path.join(app.config.outputDir, "analytics.md");
        await writeFile(file, `${md}\n`, "utf8");
        console.log(`✔ Uloženo: ${file}`);
      }
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`).catch(() => undefined);
      return;
    }

    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

/** `community …` – správa komunitních událostí z CLI. */
async function communityCommand(app: SeriesApp, args: string[]) {
  const [sub, ...rest] = args;
  const valued = ["--field", "--question", "--hours", "--min-votes", "--priority", "--metric", "--target", "--reward", "--milestone", "--total", "--by", "--platform", "--note", "--desc", "--target-episode"];
  const pos = positional(rest, valued);
  const num = (name: string) => {
    const v = flag(rest, name);
    if (v === undefined) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n)) throw new AppError(`${name} musí být číslo.`);
    return n;
  };
  const common = { priority: num("--priority"), targetEpisode: num("--target-episode") ?? null, scriptHint: flag(rest, "--note") };
  const show = async (id: string) => {
    const ev = await app.getCommunityEvent(id);
    const { next, nextEpisode } = await app.listCommunity();
    console.log(formatCommunityList([ev], next, nextEpisode));
  };
  const create = async (input: CreateEventInput) => {
    const ev = await app.createCommunityEvent(input);
    console.log(`✔ Založeno: ${ev.id} (${ev.status})`);
    await show(ev.id);
  };
  switch (sub) {
    case undefined:
    case "list": {
      const { events, next, nextEpisode } = await app.listCommunity();
      return console.log(formatCommunityList(events, next, nextEpisode));
    }
    case "poll": {
      const [title, ...options] = pos;
      if (!title || options.length < 2) throw new AppError('Použití: community poll "<název>" "<možnost 1>" "<možnost 2>" … [--field text]');
      const field = PollFieldSchema.parse(flag(rest, "--field") ?? "text");
      return create({
        kind: "detail_vote",
        title,
        ...common,
        poll: {
          question: flag(rest, "--question") ?? title,
          field,
          options: options.map((o) => ({ value: o })),
          durationHours: num("--hours"),
          minVotes: num("--min-votes"),
          allowSuggestions: rest.includes("--no-suggestions") ? false : undefined,
        },
      });
    }
    case "challenge": {
      const [title] = pos;
      const metric = flag(rest, "--metric") as ChallengeMetric | undefined;
      if (!title || !metric || !(CHALLENGE_METRICS as readonly string[]).includes(metric)) {
        throw new AppError(`Použití: community challenge "<název>" --metric ${CHALLENGE_METRICS.join("|")} --target N --reward "…"`);
      }
      return create({ kind: "challenge", title, ...common, challenge: { metric, target: num("--target") ?? 0, reward: flag(rest, "--reward") ?? "", durationHours: num("--hours") } });
    }
    case "match": {
      const oi = rest.indexOf("--options");
      const [title, description] = positional(oi >= 0 ? rest.slice(0, oi) : rest, valued);
      if (!title) throw new AppError('Použití: community match "<název>" ["popis"] [--options "A" "B"]');
      const options = oi >= 0 ? positional(rest.slice(oi + 1), valued) : [];
      return create({
        kind: "special_match",
        title,
        description,
        ...common,
        poll: options.length >= 2 ? { question: flag(rest, "--question") ?? `${title}: co vybereme?`, field: "match", options: options.map((o) => ({ value: o })), durationHours: num("--hours") } : null,
      });
    }
    case "milestone": {
      const [title, description] = pos;
      if (!title) throw new AppError('Použití: community milestone "<název>" ["popis"] --milestone <id> | --total N');
      return create({ kind: "milestone", title, description, ...common, trigger: { milestoneId: flag(rest, "--milestone") ?? null, treasuryTotal: num("--total") ?? null } });
    }
    case "idea": {
      const [title, description] = pos;
      if (!title) throw new AppError('Použití: community idea "<nápad>" ["popis"] [--by přezdívka] [--platform youtube]');
      return create({ kind: "idea", title, description: description ?? flag(rest, "--desc"), ...common, source: { type: "viewer", by: flag(rest, "--by") ?? "anonym", platform: flag(rest, "--platform") ?? null } });
    }
    case "approve":
    case "reject": {
      const id = pos[0];
      if (!id) throw new AppError(`Použití: community ${sub} <id>`);
      const ev = await app.moderateCommunityEvent(id, { approve: sub === "approve", by: flag(rest, "--by"), note: flag(rest, "--note") });
      return console.log(`✔ ${ev.id}: ${ev.status}`);
    }
    case "vote": {
      const [id, voterId, choice] = pos;
      if (!id || !voterId || !choice) throw new AppError("Použití: community vote <id> <userId> <možnost|číslo>");
      const optionId = /^\d+$/.test(choice) ? `o${choice}` : choice;
      await app.voteCommunityPoll(id, { voterId, optionId });
      console.log(`✔ Hlas ${voterId} → ${optionId}`);
      return show(id);
    }
    case "suggest": {
      const [id, by, label] = pos;
      if (!id || !by || !label) throw new AppError('Použití: community suggest <id> <userId> "<návrh>"');
      await app.suggestCommunityOption(id, { by, label });
      return show(id);
    }
    case "close": {
      const id = pos[0];
      if (!id) throw new AppError("Použití: community close <id> [--force]");
      const ev = await app.closeCommunityPoll(id, { force: rest.includes("--force") });
      console.log(ev.result ? `✔ ${ev.id}: vyhrálo „${ev.result.label}“ – ${ev.result.detail}` : `⚠ ${ev.id}: ${ev.status} (málo hlasů)`);
      return;
    }
    default:
      throw new AppError(`Neznámý podpříkaz community ${sub}. Nápověda: npm run cli -- help`);
  }
}

/** `distribution …` – publikační kalendář (krok 9). */
async function distributionCommand(app: SeriesApp, args: string[]) {
  const [first, ...more] = args;
  const subs = ["list", "plan", "schedule", "publish", "skip", "unschedule", "show"];
  const sub = first && subs.includes(first) ? first : "list";
  const rest = sub === first ? more : args;
  const valued = ["--episode", "--platform", "--status", "--at", "--url", "--note"];
  const [target] = positional(rest, valued);
  const platform = flag(rest, "--platform");
  if (platform !== undefined && !PLATFORM_IDS.includes(platform as PlatformId)) throw new AppError(`--platform: neznámá platforma „${platform}“ (povolené: ${PLATFORM_IDS.join(", ")}).`);
  const need = (what: string) => {
    if (!target) throw new AppError(`Chybí ${what} (npm run cli -- distribution ${sub} <${what}>).`);
    return target;
  };
  const printChanged = (entries: DistributionEntry[]) => {
    for (const e of entries) console.log(`✔ ${e.id} → ${STATUS_LABEL[e.status]}${e.scheduledAt && e.status === "scheduled" ? ` (${formatLocal(app.config.distribution.timezone, e.scheduledAt)})` : ""}${e.url ? ` ${e.url}` : ""}`);
  };
  switch (sub) {
    case "list": {
      const status = flag(rest, "--status");
      if (status !== undefined && !DISTRIBUTION_STATUSES.includes(status as DistributionStatus)) throw new AppError(`--status: neznámý stav „${status}“ (povolené: ${DISTRIBUTION_STATUSES.join(", ")}).`);
      const filter = { episodeId: flag(rest, "--episode") ?? target, platform: platform as PlatformId | undefined, status: status as DistributionStatus | undefined };
      if (rest.includes("--json")) return console.log(JSON.stringify(await app.listDistribution(filter), null, 2));
      const md = await app.distributionMarkdown(filter);
      console.log(md);
      if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${md}\n`).catch(() => undefined);
      return;
    }
    case "plan": {
      const id = target ?? (await app.listEpisodes()).at(-1)?.id;
      if (!id) throw new AppError("Zatím není žádný díl.");
      const entries = await app.planDistribution(id);
      console.log(`📅 ${id}: ${entries.length} výstupů pro platformy → ${path.join(app.config.outputDir, "episodes", id, "distribution")}`);
      for (const e of entries) {
        console.log(`  ${e.ready ? "✅" : "⚠️ "} ${e.platform.padEnd(16)} ${e.asset.padEnd(13)} ${e.aspect ?? "–"}  ${STATUS_LABEL[e.status]}${e.ready ? "" : ` – ${e.blockers.join(" ")}`}`);
      }
      console.log(`\nTexty: ${path.join(app.config.outputDir, "episodes", id, "distribution")}/<platforma>-<výstup>.txt, kalendář: ${path.join(app.config.outputDir, "distribution-calendar.md")}`);
      return;
    }
    case "schedule":
      return printChanged(await app.scheduleDistribution(need("id"), { at: flag(rest, "--at"), platform: platform as PlatformId | undefined }));
    case "publish":
      return printChanged(await app.publishDistribution(need("id"), { url: flag(rest, "--url") ?? null, note: flag(rest, "--note") }));
    case "skip":
      return printChanged(await app.skipDistribution(need("id"), { note: flag(rest, "--note") }));
    case "unschedule":
      return printChanged(await app.unscheduleDistribution(need("id")));
    case "show": {
      const id = need("id");
      const e = (await app.listDistribution()).entries.find((x) => x.id === id);
      if (!e) throw new AppError(`Záznam ${id} neexistuje (distribution list).`, 404);
      if (rest.includes("--json")) return console.log(JSON.stringify(e, null, 2));
      const t = e.texts;
      console.log(`# ${e.id} – ${STATUS_LABEL[e.status]}\nSoubor: ${e.file ?? "–"}\n`);
      if (t.title) console.log(`Název: ${t.title}\n`);
      console.log(`${t.caption}\n`);
      if (t.firstComment) console.log(`Připnutý komentář: ${t.firstComment}`);
      for (const w of t.warnings) console.log(`⚠️  ${w}`);
      return;
    }
  }
}

const formatSec = (s: number) => (s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`);

/** Kdo příkaz spustil – do historie běhu (cron/CI nastaví PIPELINE_TRIGGER). */
const TRIGGER = process.env.PIPELINE_TRIGGER?.trim() || (process.env.GITHUB_ACTIONS === "true" ? "ci" : "cli");

const flag = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const positional = (args: string[], valued: string[] = []) => args.filter((a, i) => !a.startsWith("--") && !valued.includes(args[i - 1] ?? ""));
/** --mode full_episode|daily_short (také --short / --full). */
function formatArg(args: string[]): EpisodeFormat | undefined {
  if (args.includes("--short")) return "daily_short";
  if (args.includes("--full")) return "full_episode";
  const v = flag(args, "--mode");
  if (v === undefined) return undefined;
  const parsed = EpisodeFormatSchema.safeParse(v.replace("-", "_"));
  if (!parsed.success) throw new AppError(`--mode: neznámý formát „${v}“ (povolené: ${EPISODE_FORMATS.join(", ")}).`);
  return parsed.data;
}
/** --format 16:9|9:16 (také 16x9 / 9x16). */
function aspectArg(args: string[]): AspectRatio | undefined {
  const v = flag(args, "--format");
  if (v === undefined) return undefined;
  const parsed = AspectRatioSchema.safeParse(v.replace("x", ":"));
  if (!parsed.success) throw new AppError(`--format: neznámý poměr stran „${v}“ (povolené: ${ASPECT_RATIOS.join(", ")}).`);
  return parsed.data;
}

async function finishRun(app: SeriesApp, report: RunReport) {
  console.log(formatRunReport(report));
  // GitHub Actions: shrnutí běhu do záložky Summary
  if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, `${formatRunReport(report, true)}\n\n`).catch(() => undefined);
  for (const e of report.episodes) if (e.episodeId) printView(await app.pipelineView(e.episodeId));
  if (!report.ok) process.exitCode = 1;
}

const STATUS_ICON: Record<PipelineView["steps"][number]["status"], string> = { done: "✅", pending: "·", running: "⏳", failed: "❌", waiting: "⏸" };

function printStatus(s: PipelineStatus) {
  console.log(`\n⚙  Pipeline – ${s.mode === "dry-run" ? "DRY-RUN (výchozí, nic se nenahrává)" : "ŽIVÝ režim"} · publisher ${s.publisher.name}${s.publisher.ok ? "" : ` ⚠ ${s.publisher.detail}`}`);
  console.log(`   Schválení: ${s.requireApproval || s.mode === "live" ? "povinné" : "nepovinné (dry-run)"} · automatické pokusy max ${s.maxAttempts}× · plánovač ${s.autoRunSec > 0 ? `každých ${s.autoRunSec} s` : "vypnutý"}\n`);
  console.log(`   díl      fáze                             ${["kolo", "scén.", "audio", "video", "bal.", "schv.", "pub."].map((x) => x.padEnd(6)).join("")}`);
  for (const v of s.runs) {
    const cells = v.steps.map((st) => STATUS_ICON[st.status].padEnd(st.status === "pending" ? 6 : 5)).join("");
    console.log(`   ${(v.episodeId ?? `díl ${v.episodeNumber}`).padEnd(8)} ${v.stageLabel.slice(0, 32).padEnd(32)} ${cells}`);
    if (v.failure) console.log(`            ❌ ${v.failure.step}: ${v.failure.reason}`);
  }
  const next = s.runs.filter((v) => v.stage !== "published" && v.stage !== "draft").at(-1) ?? s.runs.at(-1);
  if (next) console.log(`\n   Další krok (${next.episodeId ?? next.episodeNumber}): ${next.nextAction}`);
  console.log("   Detail: npm run cli -- pipeline <episodeId>\n");
}

function printView(v: PipelineView, detail = false) {
  console.log(`\n📋 ${v.episodeId ?? `díl ${v.episodeNumber}`}${v.title ? ` „${v.title}“` : ""} – ${v.stageLabel}`);
  for (const st of v.steps) {
    const attempts = st.attempts > 1 ? ` (${st.attempts}× pokus)` : "";
    console.log(`   ${STATUS_ICON[st.status]} ${st.label.padEnd(20)} ${st.note ? st.note.slice(0, 100) : ""}${attempts}`);
  }
  if (v.failure) console.log(`   ❌ Selhalo: ${v.failure.step} – ${v.failure.reason}${v.failure.code ? ` [${v.failure.code}]` : ""}`);
  if (v.approval) console.log(`   ${v.approval.status === "approved" ? "👍 Schváleno" : "👎 Zamítnuto"}: ${v.approval.by}${v.approval.note ? ` – ${v.approval.note}` : ""}${v.approval.valid ? "" : " (pro starší balíček – neplatí)"}`);
  if (v.publication) console.log(`   🚀 ${v.publication.dryRun ? "Dry-run" : "Publikováno"} (${v.publication.publisher}): ${v.publication.url ?? v.publication.receiptPath ?? ""}${v.publication.valid ? "" : " (neaktuální)"}`);
  console.log(`   ➜ ${v.nextAction}`);
  if (detail && v.history.length) {
    console.log("   Historie:");
    for (const h of v.history) console.log(`     ${h.at.slice(0, 19).replace("T", " ")}  ${(h.step ?? "").padEnd(8)} ${h.event.padEnd(11)} ${h.note ?? ""}${h.trigger ? ` [${h.trigger}]` : ""}`);
  }
}

function printPackage(pkg: PublicationPackage) {
  const m = pkg.metadata;
  console.log(`✔ Balíček ${pkg.episodeId} (${pkg.fingerprint}) → ${pkg.files.dir}`);
  console.log(`\n   Název: ${m.title}`);
  console.log(`   Tagy (${m.tags.length}): ${m.tags.join(", ")}`);
  console.log(`   Kapitoly${pkg.chapters.valid ? "" : " ⚠ YouTube je nezobrazí (min. 3 kapitoly po ≥ 10 s)"}:`);
  for (const line of formatChapters(pkg.chapters).split("\n")) console.log(`     ${line}`);
  console.log(`   Klipy:`);
  printClips(pkg.clips, "     ");
  console.log(`   Kvalita: ${pkg.quality.status.toUpperCase()}${pkg.quality.liveReady ? "" : " – naostro zatím nepublikovat"}`);
  for (const c of pkg.quality.checks) if (c.status !== "pass") console.log(`     ${c.status === "fail" ? "❌" : "⚠"} ${c.label}: ${c.detail}`);
  console.log(`   Sociální sítě: ${m.social.short}`);
  if (pkg.files.thumbnail) console.log(`   Náhled: ${pkg.files.thumbnail}`);
  console.log(`   Ke kontrole: ${pkg.files.review}`);
  for (const w of pkg.warnings) console.log(`   ⚠ ${w}`);
}

const CLIP_KIND: Record<string, string> = { humor: "😂 humor", twist: "🔄 zvrat", vote: "🗳  výzva" };
function printClips(clips: EpisodeClip[], indent = "   ") {
  for (const c of clips) {
    console.log(`${indent}${c.id}  ${(CLIP_KIND[c.kind] ?? c.kind).padEnd(9)} ${clock(c.startTimeSeconds)} +${c.durationSeconds.toFixed(1)} s  skóre ${c.score.toFixed(2)}  ${c.title}`);
    console.log(`${indent}       „${c.hook}“ ${c.hashtags.join(" ")}`);
    if (c.file) console.log(`${indent}       16:9 ${c.file}${c.files.vertical ? ` · 9:16 ${c.files.vertical}` : ""}`);
  }
}

const SEVERITY_ICON = { error: "❌", warn: "⚠ ", info: "· " } as const;
function printPacing(r: PacingReport) {
  const s = r.stats;
  const icon = r.status === "pass" ? "✅" : r.status === "warn" ? "⚠ " : "❌";
  console.log(`\n${icon} Tempo ${r.episodeId}: ${r.status.toUpperCase()} · skóre ${r.score}/100 · ${r.measured ? "změřeno z audia" : "odhad z textu"}`);
  console.log(`   Délka ${clock(s.totalSec)} / cíl ${clock(s.targetSec)}  ${bar(s.totalSec, s.targetSec, 20)} ${Math.round(s.ratio * 100)} %`);
  console.log(`   ${s.scenes} scén, ${s.shots} záběrů (Ø ${s.avgShotSec.toFixed(1)} s, nejdelší ${s.longestShotSec.toFixed(1)} s), ${s.lines} replik (nejdelší ${s.longestLineSec.toFixed(1)} s)`);
  console.log(`   Změny obrazu ${s.changesPerMinute}/min, nejdelší statické místo ${s.longestStaticSec.toFixed(1)} s, ${s.wordsPerMinute} slov/min, řeč ${Math.round(s.speechShare * 100)} % času`);
  const shown = r.issues.filter((i) => i.severity !== "info");
  for (const i of shown.slice(0, 15)) console.log(`   ${SEVERITY_ICON[i.severity]} ${i.message}${i.autoFixable ? "  [--fix]" : ""}`);
  if (shown.length > 15) console.log(`   … a dalších ${shown.length - 15} (celý report: pacing-report.md)`);
}

function printIngest(r: IngestionResult, currency: string) {
  if (r.duplicate) return console.log(`↺ ${r.label}: dávka ${r.batchId} už byla započtena – beze změny.`);
  const sign = (n: number) => `${n > 0 ? "+" : ""}${n}`;
  console.log(`✔ ${r.label} → kolo ${r.roundId}: ${sign(r.pointsDelta + r.eventPoints)} ${currency} (souhrny ${sign(r.pointsDelta)}, události ${sign(r.eventPoints)}), hlasy ${Object.entries(r.votesDelta).map(([k, n]) => `${k} ${sign(n)}`).join(", ") || "0"}`);
  const inter = Object.entries(r.interactionsDelta).filter(([, n]) => n !== 0);
  if (inter.length) console.log(`   Interakce: ${inter.map(([k, n]) => `${k} ${sign(n)}`).join(", ")}`);
  const ev = r.events;
  if (ev.length) {
    const count = (st: string) => ev.filter((e) => e.status === st).length;
    console.log(`   Události: ${count("applied")} započteno, ${count("duplicate")} duplicitních, ${count("rejected")} odmítnuto`);
    for (const e of ev.filter((x) => x.status === "rejected").slice(0, 5)) console.log(`     ✖ ${e.id}: ${e.reason}`);
  }
  console.log(`   Kasa: ${r.treasuryBalance} ${currency} · součty zdroje: ${Object.entries(r.totals?.votes ?? {}).map(([k, n]) => `${k} ${n}`).join(", ") || "bez hlasů"}`);
  for (const m of r.reachedMilestones) console.log(`🏆 Odemčeno: ${m.title}`);
  for (const w of r.warnings) console.log(`   ⚠ ${w}`);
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
  console.log(`🎨 Vizuální plán ${plan.episodeId} „${plan.title}“ (${plan.aspect}) – ${clock(plan.totalDurationSeconds)}, ${plan.segments.length} segmentů\n`);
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

function printVideo(ep: EpisodeScript, preview: boolean, format?: AspectRatio) {
  const v = ep.video!;
  const variant = format && format !== (v.aspect ?? "16:9") ? v.variants?.find((x) => x.aspect === format) : null;
  if (variant) {
    const r = (preview ? variant.preview : variant.full)!;
    console.log(`✔ ${preview ? "Náhled" : "Video"} ${ep.id} – varianta ${format}: ${r.path}`);
    console.log(`   ${r.width}×${r.height} @ ${r.fps} fps · ${clock(r.durationSeconds)} · ${(r.sizeBytes / 1_048_576).toFixed(1)} MB · plán ${variant.planPath}`);
    for (const w of variant.warnings) console.log(`   ⚠ ${w}`);
    return;
  }
  const r = (preview ? v.preview : v.full)!;
  console.log(`✔ ${preview ? "Náhled" : "Video"} ${ep.id} (${FORMAT_LABEL[episodeFormat(ep)]}, ${v.aspect ?? "16:9"}): ${r.path}`);
  console.log(`   ${r.width}×${r.height} @ ${r.fps} fps · ${clock(r.durationSeconds)} (od ${clock(r.fromSeconds)}) · ${(r.sizeBytes / 1_048_576).toFixed(1)} MB · render ${r.elapsedSeconds} s`);
  console.log(`   Plán: ${v.segments} segmentů, ${v.states} vizuálních stavů, ${v.boards} tabulí, ${v.subtitles} titulků → ${v.planPath}`);
  console.log(`   Obrázky: ${v.assets.library}× knihovna, ${v.assets.generated}× vygenerováno, ${v.assets.builtin ?? 0}× vestavěná kresba`);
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
