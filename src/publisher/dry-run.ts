import { existsSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PublishConfig } from "./config";
import { publicationDir } from "./package";
import type { EpisodePublisher, PublisherCheck, PublishInput, PublishOutcome } from "./types";
import { youtubeRequestPlan } from "./youtube-resource";

/**
 * Bezpečný režim (výchozí, DRY_RUN=true): kompletní publikační balíček je připravený
 * (název, popis s kapitolami, tagy, texty pro sociální sítě, náhledový obrázek, klipy, report kvality)
 * a vedle něj se uloží záznam `dry-run-receipt.json` s PŘESNÝMI požadavky, které by živá publikace
 * poslala na YouTube – ale nic se nikam neodešle.
 */
export class DryRunPublisher implements EpisodePublisher {
  readonly name = "dry-run";
  readonly dryRun = true;

  constructor(private readonly settings: PublishConfig) {}

  async check(): Promise<PublisherCheck> {
    return { ok: true, detail: "Dry-run: balíček se připraví a uloží, nic se nenahraje.", missing: [] };
  }

  async publish({ pkg, outputRoot, now }: PublishInput): Promise<PublishOutcome> {
    const size = (rel: string | null) => {
      if (!rel) return null;
      const abs = path.join(outputRoot, rel);
      return existsSync(abs) ? statSync(abs).size : null;
    };
    const files = { video: size(pkg.files.video), thumbnail: size(pkg.files.thumbnail), subtitles: size(pkg.files.subtitles) };
    const warnings: string[] = [];
    if (files.video === null) warnings.push("Balíček nemá video – živá publikace by selhala.");
    if (!pkg.quality.liveReady) warnings.push("Kontrola kvality živou publikaci zatím nedovoluje (viz quality-report.md).");

    const dir = publicationDir(outputRoot, pkg.episodeId);
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, "dry-run-receipt.json");
    const receipt = {
      mode: "dry-run",
      uploaded: false,
      at: now,
      episodeId: pkg.episodeId,
      packageFingerprint: pkg.fingerprint,
      packageDir: pkg.files.dir,
      title: pkg.metadata.title,
      privacyStatus: this.settings.youtube.privacyStatus,
      quality: { status: pkg.quality.status, liveReady: pkg.quality.liveReady },
      clips: pkg.clips.map((c) => ({ id: c.id, kind: c.kind, startTimeSeconds: c.startTimeSeconds, durationSeconds: c.durationSeconds, file: c.file, vertical: c.files.vertical, caption: c.caption })),
      /** Co by živá publikace (YouTube Data API v3) odeslala, v tomto pořadí. */
      wouldSend: youtubeRequestPlan(pkg, this.settings.youtube, files),
      warnings,
    };
    await writeFile(file, `${JSON.stringify(receipt, null, 2)}\n`);
    return {
      url: null,
      externalId: null,
      receiptPath: path.relative(outputRoot, file).split(path.sep).join("/"),
      note: `Dry-run: balíček ${pkg.files.dir} připraven, ${receipt.wouldSend.length} požadavků zaznamenáno, nic nenahráno.`,
      warnings,
    };
  }
}
