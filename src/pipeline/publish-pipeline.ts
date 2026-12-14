import type { EpisodeScript, ProductionStep, Publication } from "../domain";
import { packageFingerprint, preparePublicationPackage, readPublicationPackage, type EpisodePublisher, type PublicationPackage, type PublishOutcome } from "../publisher";
import { gateBlocks, gateFailureMessage, runPackageGate, writeGateReport } from "../quality-gate";
import { AppError, conflict, notFound } from "../shared/errors";
import { nowIso, type ServiceContext } from "../shared/context";
import { clipTimingFor } from "./clips-pipeline";

/**
 * Krok 5a – publikační balíček: metadata, kapitoly z časové osy scén, klipy, náhledový obrázek,
 * texty pro sociální sítě a report kvality. Nic se nenahrává.
 */
export async function prepareEpisodePackage(
  ctx: ServiceContext,
  episodeId: string,
  opts: { runExclusive?: <T>(fn: () => Promise<T>) => Promise<T> } = {},
): Promise<PublicationPackage> {
  const exclusive = opts.runExclusive ?? ((fn) => fn());
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  if (!episode.audio) throw conflict(`Díl ${episodeId} ještě nemá audio.`, "audio_missing");
  if (!episode.video?.full) throw conflict(`Díl ${episodeId} ještě nemá vyrenderované celé video.`, "video_missing");
  const [world, characters, round] = await Promise.all([ctx.repo.getWorld(), ctx.repo.getCharacters(), ctx.repo.getRound(episode.basedOn.roundId)]);

  const pkg = await preparePublicationPackage({
    episode,
    world,
    characters,
    round,
    settings: ctx.config.publish.settings,
    outputRoot: ctx.config.outputDir,
    now: nowIso(ctx),
    ffmpegPath: ctx.config.render.ffmpegPath,
    clipTiming: clipTimingFor(ctx.config),
  });
  const q = pkg.quality;
  // Kontrola kvality před „čeká na schválení“ (krok 7): kompletní soubory, metadata, kapitoly, klipy.
  const gateCfg = ctx.config.operations.qualityGate;
  const gate =
    gateCfg.enforce === "off"
      ? null
      : await runPackageGate({
          episode,
          pkg,
          currentFingerprint: packageFingerprint(episode, ctx.config.publish.settings),
          outputRoot: ctx.config.outputDir,
          cfg: gateCfg,
          now: nowIso(ctx),
        });
  const saved = await exclusive(() =>
    saveStep(
      ctx,
      episodeId,
      {
        stage: "package",
        provider: "publisher",
        status: "done",
        outputRef: pkg.files.review,
        note: `Balíček ${pkg.fingerprint}: ${pkg.chapters.chapters.length} kapitol, ${pkg.clips.length} klipů, ${pkg.metadata.tags.length} tagů; kvalita ${q.status}${q.liveReady ? "" : " (naostro zatím ne)"}.`,
        at: nowIso(ctx),
      },
      undefined,
      gate
        ? (ep) => ({
            ...ep,
            qualityGate: { video: ep.qualityGate?.video ?? null, package: gate },
            production: {
              ...ep.production,
              steps: [
                ...ep.production.steps.filter((s) => s.stage !== "qa_package"),
                {
                  stage: "qa_package",
                  provider: "quality-gate",
                  status: gate.status === "fail" ? "failed" : "done",
                  outputRef: `episodes/${episodeId}/quality-gate.md`,
                  note: `Kontrola balíčku: ${gate.status.toUpperCase()} (${gate.checks.filter((c) => c.status === "pass").length}/${gate.checks.length} v pořádku, režim ${gate.enforce}).`,
                  at: nowIso(ctx),
                },
              ],
            },
          })
        : undefined,
    ),
  );
  if (gate) {
    await writeGateReport(ctx.config.outputDir, episodeId, { video: saved.qualityGate?.video ?? null, package: gate });
    if (gateBlocks(gate)) throw new AppError(gateFailureMessage(gate, episodeId), 422, "quality_gate_failed");
  }
  return pkg;
}

/**
 * Krok 5b – publikace přes adaptér (DryRunPublisher / YouTubePublisher).
 * Kontroly: aktuální balíček, schválení (u živé publikace vždy), kvalita, připravenost publisheru.
 */
export async function publishEpisodePackage(
  ctx: ServiceContext,
  publisher: EpisodePublisher,
  episodeId: string,
  opts: {
    /** Krok schválení je splněný (u živé publikace vždy člověkem, viz automation/state.ts). */
    approved: boolean;
    currentFingerprint: string;
    runExclusive?: <T>(fn: () => Promise<T>) => Promise<T>;
  },
): Promise<{ episode: EpisodeScript; publication: Publication; outcome: PublishOutcome }> {
  const exclusive = opts.runExclusive ?? ((fn) => fn());
  const episode = await ctx.repo.getEpisode(episodeId);
  if (!episode) throw notFound(`Díl ${episodeId}`);
  const pkg = await readPublicationPackage(ctx.config.outputDir, episodeId);
  if (!pkg || pkg.fingerprint !== opts.currentFingerprint) {
    throw conflict(`Publikační balíček dílu ${episodeId} chybí nebo neodpovídá aktuálnímu videu – připrav ho znovu.`, "package_stale");
  }
  if (!opts.approved) {
    throw new AppError(`Díl ${episodeId} čeká na schválení (npm run cli -- approve ${episodeId}).`, 409, "approval_required");
  }
  if (!publisher.dryRun && !pkg.quality.liveReady) {
    const bad = pkg.quality.checks.filter((c) => c.status === "fail" || (c.blocksLive && c.status !== "pass")).map((c) => `${c.label}: ${c.detail}`);
    throw new AppError(`Kontrola kvality nedovoluje živou publikaci: ${bad.join(" · ")}`, 409, "quality_blocked");
  }
  const check = await publisher.check();
  if (!check.ok) throw new AppError(check.detail, 503, "publisher_unavailable");

  try {
    const outcome = await publisher.publish({ pkg, episode, outputRoot: ctx.config.outputDir, now: nowIso(ctx) });
    const publication: Publication = {
      publisher: publisher.name,
      dryRun: publisher.dryRun,
      at: nowIso(ctx),
      packageFingerprint: pkg.fingerprint,
      url: outcome.url,
      externalId: outcome.externalId,
      receiptPath: outcome.receiptPath,
      note: [outcome.note, ...outcome.warnings].join(" "),
    };
    const updated = await exclusive(() =>
      saveStep(
        ctx,
        episodeId,
        { stage: "publish", provider: publisher.name, status: publisher.dryRun ? "skipped" : "done", outputRef: outcome.url ?? outcome.receiptPath, note: publication.note, at: nowIso(ctx) },
        publisher.dryRun ? undefined : "published",
      ),
    );
    return { episode: updated, publication, outcome };
  } catch (err) {
    await exclusive(() =>
      saveStep(ctx, episodeId, { stage: "publish", provider: publisher.name, status: "failed", outputRef: null, note: (err as Error).message, at: nowIso(ctx) }),
    ).catch(() => undefined);
    // Chyba platformy (API, síť, OAuth) → 502 s kódem pro záznam běhu
    throw err instanceof AppError ? err : new AppError(`${publisher.name}: ${(err as Error).message}`, 502, "publish_failed");
  }
}

async function saveStep(
  ctx: ServiceContext,
  episodeId: string,
  step: ProductionStep,
  status?: EpisodeScript["production"]["status"],
  patch?: (ep: EpisodeScript) => EpisodeScript,
): Promise<EpisodeScript> {
  const fresh = await ctx.repo.getEpisode(episodeId);
  if (!fresh) throw notFound(`Díl ${episodeId}`);
  const steps = [...fresh.production.steps.filter((s) => s.stage !== step.stage), step];
  let updated: EpisodeScript = { ...fresh, production: { status: status ?? fresh.production.status, steps } };
  if (patch) updated = patch(updated);
  await ctx.repo.commit({ episodes: [updated] });
  return updated;
}
