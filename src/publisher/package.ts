import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Character, EpisodeScript, VotingRound, WorldState } from "../domain";
import { planClips, renderEpisodeClips, type ClipTimingOptions, type EpisodeClip } from "../clips";
import { findFfmpeg, runFfmpeg } from "../renderer/ffmpeg";
import { svgToPng } from "../visual/raster";
import { buildChapters, formatChapters, type ChapterList } from "./chapters";
import type { PublishConfig } from "./config";
import { buildEpisodeMetadata, type EpisodeMetadata } from "./metadata";
import { buildQualityReport, formatQualityReport, type QualityReport } from "./quality";
import { thumbnailSvg } from "./thumbnail";
import { ytTimestamp } from "./timeline";

/*
 * Publikační balíček dílu – vše, co schvalovatel kontroluje a co se nahraje na platformu:
 *
 *   OUTPUT_DIR/episodes/ep-002/publish/
 *   ├── package.json         kompletní balíček (metadata, kapitoly, klipy, kvalita, soubory, otisk)
 *   ├── review.md            přehled pro schválení
 *   ├── title.txt, description.txt, tags.txt, chapters.txt, social.md
 *   ├── quality-report.md
 *   ├── thumbnail.png        náhledový obrázek 1280×720
 *   (klipy jsou zvlášť v episodes/ep-002/clips/ – viz modul clips: 16:9, 9:16, titulky, popisky)
 *
 * Balíček se při změně dílu (nové video, jiná metadata) vytvoří znovu – pozná se to podle otisku.
 * Záznamy publikace (dry-run, YouTube) jsou zvlášť v episodes/ep-002/publication/ a přepisem balíčku nezmizí.
 */

export const PACKAGE_VERSION = 1;

export interface PublicationPackage {
  version: typeof PACKAGE_VERSION;
  episodeId: string;
  episodeNumber: number;
  series: string;
  createdAt: string;
  /** Otisk vstupů (díl, audio, video, nastavení) – schválení a publikace platí jen pro stejný otisk. */
  fingerprint: string;
  metadata: EpisodeMetadata;
  chapters: ChapterList;
  clips: EpisodeClip[];
  quality: QualityReport;
  files: {
    dir: string;
    video: string | null;
    subtitles: string | null;
    thumbnail: string | null;
    review: string;
  };
  warnings: string[];
}

export interface PackageInput {
  episode: EpisodeScript;
  world: WorldState;
  characters: Character[];
  round: VotingRound | null;
  settings: PublishConfig;
  outputRoot: string;
  now: string;
  ffmpegPath?: string | null;
  /** Odhad časů pro díl bez audia (kontrola tempa); null = podle durationSec záběrů. */
  clipTiming?: ClipTimingOptions | null;
}

export const publishDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId, "publish");
export const publicationDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId, "publication");

/**
 * Otisk vstupů balíčku. Mění se s novým audiem/videem, změnou názvu či hlasování a se změnou
 * nastavení metadat/kapitol/klipů – ne s průběžným stavem kasy (ten se v balíčku zachytí k okamžiku přípravy).
 */
export function packageFingerprint(episode: EpisodeScript, settings: PublishConfig): string {
  const { pipeline: _p, youtube: _y, ...relevant } = settings;
  const source = {
    v: PACKAGE_VERSION,
    id: episode.id,
    title: episode.title,
    logline: episode.logline,
    synopsis: episode.synopsis,
    basedOn: episode.basedOn,
    nextVote: episode.nextVote,
    scenes: episode.scenes.map((s) => [s.sceneNumber, s.locationId, s.summary, s.startTimeSeconds, s.durationSeconds]),
    audio: episode.audio ? [episode.audio.generatedAt, episode.audio.totalDurationSeconds] : null,
    video: episode.video?.full ? [episode.video.full.path, episode.video.full.renderedAt, episode.video.full.sizeBytes] : null,
    settings: relevant,
  };
  return createHash("sha256").update(JSON.stringify(source)).digest("hex").slice(0, 16);
}

/**
 * Krok 9: krátký denní díl je sám o sobě krátké svislé video – klipy (upoutávky) se z něj nevyřezávají.
 * Upoutávky 9:16 vznikají z hlavních dílů (klipy + varianta episode-9x16.mp4).
 */
export function clipsConfigFor<T extends { count: number }>(clips: T, episode: Pick<EpisodeScript, "format">): T {
  return episode.format === "daily_short" ? { ...clips, count: 0 } : clips;
}

/** Metadata, kapitoly a klipy bez práce se soubory – náhled v UI i nad dílem bez videa. */
export function buildPackageContent(input: Omit<PackageInput, "outputRoot" | "now" | "ffmpegPath">): {
  metadata: EpisodeMetadata;
  chapters: ChapterList;
  clips: EpisodeClip[];
  clipWarnings: string[];
} {
  const chapters = buildChapters(input.episode, input.world, input.settings.chapters);
  const plan = planClips({
    episode: input.episode,
    characters: input.characters,
    world: input.world,
    config: clipsConfigFor(input.settings.clips, input.episode),
    timing: input.clipTiming ?? null,
    voteUrl: input.settings.metadata.voteUrl,
  });
  const metadata = buildEpisodeMetadata({ ...input, chapters, clips: plan.clips, config: input.settings.metadata });
  return { metadata, chapters, clips: plan.clips, clipWarnings: plan.warnings };
}

/** Připraví a uloží kompletní publikační balíček (nic nenahrává). */
export async function preparePublicationPackage(input: PackageInput): Promise<PublicationPackage> {
  const { episode, settings, outputRoot } = input;
  const rel = (abs: string) => path.relative(outputRoot, abs).split(path.sep).join("/");
  const finalDir = publishDir(outputRoot, episode.id);
  const dir = `${finalDir}.tmp-${process.pid}`;
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const warnings: string[] = [];

  try {
    const content = buildPackageContent(input);
    const { metadata, chapters } = content;
    const quality = await buildQualityReport(episode, outputRoot, settings.quality);
    const video = episode.video?.full ? path.join(outputRoot, episode.video.full.path) : null;
    const hasVideo = Boolean(video && existsSync(video));
    const ffmpeg = hasVideo ? await findFfmpeg(input.ffmpegPath ?? null) : null;
    if (hasVideo && !ffmpeg) warnings.push("FFmpeg nenalezen – klipy se nevyřízly a náhledový obrázek je bez snímku z videa.");

    // Klipy (modul clips): 16:9 + 9:16, titulky a popisky v episodes/<id>/clips/ – znovu jen při změně.
    const clipsManifest = await renderEpisodeClips({
      episode,
      plan: { episodeId: episode.id, measured: Boolean(episode.audio), totalSec: episode.audio?.totalDurationSeconds ?? 0, clips: content.clips, warnings: content.clipWarnings },
      config: clipsConfigFor(settings.clips, episode),
      outputRoot,
      seriesTitle: input.world.series.title,
      now: input.now,
      ffmpegPath: input.ffmpegPath ?? null,
    });
    const clips = clipsManifest.clips;
    warnings.push(...clipsManifest.warnings);

    // Náhledový obrázek: snímek z nejlepšího klipu (nebo ze 40 % dílu) + název.
    let frame: string | null = null;
    if (ffmpeg && video) {
      const best = clips.find((c) => c.kind === "humor") ?? clips[0];
      const at = best ? best.startTimeSeconds + Math.min(2, best.durationSeconds / 2) : (episode.audio?.totalDurationSeconds ?? 10) * 0.4;
      const framePng = path.join(dir, "frame.png");
      try {
        await runFfmpeg(ffmpeg.path, ["-y", "-hide_banner", "-loglevel", "error", "-ss", at.toFixed(3), "-i", video, "-frames:v", "1", "-vf", `scale=${settings.thumbnail.width}:${settings.thumbnail.height}:force_original_aspect_ratio=increase,crop=${settings.thumbnail.width}:${settings.thumbnail.height}`, framePng]);
        frame = `data:image/png;base64,${(await readFile(framePng)).toString("base64")}`;
        await rm(framePng, { force: true });
      } catch (err) {
        warnings.push(`Snímek pro náhledový obrázek se nepodařilo získat: ${(err as Error).message}`);
      }
    }
    const hook = metadata.vote ? (metadata.vote.outcome === "funded" ? "fanoušci rozhodli" : "kasa nestačila") : null;
    const thumb = await svgToPng(
      thumbnailSvg({ width: settings.thumbnail.width, height: settings.thumbnail.height, frame, series: input.world.series.title, episodeNumber: episode.episodeNumber, title: episode.title, hook }),
    );
    await writeFile(path.join(dir, "thumbnail.png"), thumb);

    const pkg: PublicationPackage = {
      version: PACKAGE_VERSION,
      episodeId: episode.id,
      episodeNumber: episode.episodeNumber,
      series: input.world.series.title,
      createdAt: input.now,
      fingerprint: packageFingerprint(episode, settings),
      metadata,
      chapters,
      clips,
      quality,
      files: {
        dir: rel(finalDir),
        video: hasVideo ? rel(video!) : null,
        subtitles: episode.video?.subtitlesPath && existsSync(path.join(outputRoot, episode.video.subtitlesPath)) ? episode.video.subtitlesPath : null,
        thumbnail: rel(path.join(finalDir, "thumbnail.png")),
        review: rel(path.join(finalDir, "review.md")),
      },
      warnings: [...new Set([...warnings, ...metadata.warnings, ...chapters.warnings])],
    };

    await writeFile(path.join(dir, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`);
    await writeFile(path.join(dir, "title.txt"), `${metadata.title}\n\n# Varianty:\n${metadata.titleVariants.join("\n")}\n`);
    await writeFile(path.join(dir, "description.txt"), `${metadata.description}\n`);
    await writeFile(path.join(dir, "tags.txt"), `${metadata.tags.join(", ")}\n`);
    await writeFile(path.join(dir, "chapters.txt"), `${formatChapters(chapters)}\n`);
    await writeFile(path.join(dir, "social.md"), socialMarkdown(metadata));
    await writeFile(path.join(dir, "quality-report.md"), formatQualityReport(quality));
    await writeFile(path.join(dir, "review.md"), reviewMarkdown(pkg));

    // Atomická výměna: starý balíček zmizí, až je nový celý zapsaný.
    await rm(finalDir, { recursive: true, force: true });
    await rename(dir, finalDir);
    return pkg;
  } catch (err) {
    await rm(dir, { recursive: true, force: true });
    throw err;
  }
}

export async function readPublicationPackage(outputRoot: string, episodeId: string): Promise<PublicationPackage | null> {
  const file = path.join(publishDir(outputRoot, episodeId), "package.json");
  if (!existsSync(file)) return null;
  try {
    const pkg = JSON.parse(await readFile(file, "utf8")) as PublicationPackage;
    return pkg.version === PACKAGE_VERSION ? pkg : null;
  } catch {
    return null;
  }
}

function socialMarkdown(m: EpisodeMetadata): string {
  return [
    "# Texty pro sociální sítě",
    "",
    `## Krátký post (${m.social.short.length}/280 znaků)`,
    "",
    m.social.short,
    "",
    "## Instagram / TikTok / Shorts",
    "",
    m.social.caption,
    "",
    "## Komunita / Discord / Facebook",
    "",
    m.social.community,
    "",
  ].join("\n");
}

const CLIP_KIND = { humor: "humor", twist: "zvrat", vote: "hlasování" } as const;

function reviewMarkdown(p: PublicationPackage): string {
  const q = p.quality;
  const icon = { pass: "✅", warn: "⚠️", fail: "❌" } as const;
  return [
    `# Ke schválení: ${p.episodeId} – ${p.metadata.title}`,
    "",
    `Otisk balíčku: \`${p.fingerprint}\` · připraveno ${p.createdAt}`,
    "",
    `Kvalita: ${icon[q.status]} ${q.status}${q.liveReady ? "" : " (naostro zatím nepublikovat)"}`,
    "",
    "## Název",
    "",
    ...p.metadata.titleVariants.map((t, i) => `${i === 0 ? "**→**" : "-"} ${t}`),
    "",
    "## Popis",
    "",
    "```",
    p.metadata.description,
    "```",
    "",
    `## Tagy (${p.metadata.tags.length})`,
    "",
    p.metadata.tags.join(", "),
    "",
    "## Klipy",
    "",
    ...(p.clips.length
      ? p.clips.map(
          (c) =>
            `- **${c.id}** [${CLIP_KIND[c.kind]}] ${ytTimestamp(c.startTimeSeconds)}–${ytTimestamp(c.endTimeSeconds)} (${c.durationSeconds.toFixed(1)} s, skóre ${c.score}) – ${c.title}${/[.!?…“"]$/.test(c.title) ? "" : "."} Proč: ${c.reasons.join(", ")}` +
            `${c.file ? `\n  → \`${c.file}\`` : ""}${c.files.vertical ? ` · 9:16 \`${c.files.vertical}\`` : ""}${c.files.srt ? ` · titulky \`${c.files.srt}\`` : ""}\n  Popisek: ${c.caption}`,
        )
      : ["(žádné)"]),
    "",
    "## Kontrola kvality",
    "",
    ...q.checks.map((c) => `- ${icon[c.status]} ${c.label}: ${c.detail}`),
    "",
    ...(p.warnings.length ? ["## Upozornění", "", ...p.warnings.map((w) => `- ${w}`), ""] : []),
    "## Schválení",
    "",
    "```bash",
    `npm run cli -- approve ${p.episodeId} --by "jméno"`,
    `npm run cli -- reject ${p.episodeId} --note "co opravit"`,
    "```",
    "",
  ].join("\n");
}
