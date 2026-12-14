import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Character, WorldState } from "../domain";
import type { ResolvedAsset, VisualAssetProvider } from "./assets";
import type { OutputSettings, VisualConfig } from "./config";
import { computeLayout, type FrameLayout } from "./layout";
import type { CameraMove, EpisodeVisualPlan, SegmentPlan, VisualState } from "./plan";
import { ImageCache, svgToPng } from "./raster";
import { isUiEmpty, svgDoc, uiLayerBody, worldLayerBody, worldLayerSvg, type UiContent } from "./svg";

/*
 * Skládání vrstev: z vizuálního plánu a obrázků z knihovny vyrobí PNG snímky
 *   - vrstva scény (pozadí + postavy) pro každý vizuální stav – v rozlišení × supersample,
 *   - vrstva rozhraní (titulky, tabule, popisek) – průhledné PNG v rozlišení videa,
 * a k nim časové úseky, kdy který snímek platí. Stejné snímky se ukládají jen jednou (hash obsahu).
 */

export interface FrameSpan {
  file: string;
  start: number;
  end: number;
}

export interface ComposedSegment {
  id: string;
  label: string;
  start: number;
  end: number;
  camera: CameraMove;
  fadeInSec: number;
  fadeOutSec: number;
  world: FrameSpan[];
  ui: FrameSpan[];
}

export interface StoryboardFrame {
  sceneNumber: number | null;
  shotNumber: number | null;
  label: string;
  startTimeSeconds: number;
  file: string;
}

export interface ComposeResult {
  segments: ComposedSegment[];
  assets: ResolvedAsset[];
  storyboard: StoryboardFrame[];
  /** Kolik různých PNG snímků vzniklo. */
  frames: number;
}

export interface ComposeInput {
  plan: EpisodeVisualPlan;
  world: WorldState;
  characters: Character[];
  provider: VisualAssetProvider;
  config: VisualConfig;
  output: OutputSettings;
  framesDir: string;
  /** null = bez storyboardu */
  storyboardDir: string | null;
  /** Skládat jen úsek osy (rychlý náhled). */
  range?: { start: number; end: number };
  onProgress?: (done: number, total: number) => void;
}

export async function composeLayers(input: ComposeInput): Promise<ComposeResult> {
  const { plan, config, output, provider } = input;
  const range = input.range ?? { start: 0, end: plan.totalDurationSeconds };
  const W = output.width;
  const H = output.height;
  const layout = computeLayout(plan.aspect ?? "16:9", config);
  const uiOpts = { layout, burnInSubtitles: config.subtitles.burnIn, showSpeaker: config.subtitles.showSpeaker };
  const images = new ImageCache();
  const assets = new Map<string, ResolvedAsset>();
  const written = new Set<string>();
  await mkdir(input.framesDir, { recursive: true });
  if (input.storyboardDir) await mkdir(input.storyboardDir, { recursive: true });

  const overlaps = (s: number, e: number) => e > range.start && s < range.end;
  const segments = plan.segments.filter((s) => overlaps(s.startTimeSeconds, s.endTimeSeconds));
  const total = segments.reduce((n, s) => n + s.states.filter((st) => overlaps(st.start, st.end)).length, 0);
  let done = 0;

  const writePng = async (svg: string, prefix: string) => {
    const file = path.join(input.framesDir, `${prefix}-${createHash("sha256").update(svg).digest("hex").slice(0, 20)}.png`);
    if (!written.has(file)) {
      written.add(file);
      if (!existsSync(file)) await writeFile(file, await svgToPng(svg));
    }
    return file;
  };
  const track = (a: ResolvedAsset) => {
    assets.set(a.key, a);
    return a;
  };

  const result: ComposedSegment[] = [];
  const storyboard: StoryboardFrame[] = [];
  const seenShots = new Set<string>();

  for (const seg of segments) {
    const bg = seg.background;
    const background =
      bg.kind === "location" && bg.locationId
        ? track(await provider.background({ locationId: bg.locationId, location: input.world.locations.find((l) => l.id === bg.locationId) ?? null, timeOfDay: bg.timeOfDay }))
        : null;
    const bgRef = background ? await images.get(background.file) : null;

    const worldFor = async (state: VisualState) => {
      const chars = [];
      for (const stage of state.characters) {
        const asset = track(
          await provider.character({ characterId: stage.characterId, character: input.characters.find((c) => c.id === stage.characterId) ?? null, expression: stage.expression }),
        );
        chars.push({ stage, image: await images.get(asset.file) });
      }
      return { w: W, h: H, segment: seg, background: bgRef, characters: chars };
    };

    // Vrstva scény – jeden snímek na stav.
    const world: FrameSpan[] = [];
    for (const state of seg.states) {
      if (!overlaps(state.start, state.end)) continue;
      const layer = await worldFor(state);
      world.push({ file: await writePng(worldLayerSvg({ ...layer, scale: output.supersample }), "w"), start: state.start, end: state.end });
      input.onProgress?.(++done, total);

      // Storyboard: první stav každého záběru (+ úvod a výzva).
      const shotKey = `${seg.id}:${state.shotNumber ?? "-"}`;
      if (input.storyboardDir && !seenShots.has(shotKey)) {
        seenShots.add(shotKey);
        const ui = uiAt(seg, (state.start + state.end) / 2);
        const sw = config.assets.storyboardWidth;
        const svg = svgDoc(W, H, worldLayerBody(layer) + uiLayerBody(W, H, ui, uiOpts), sw, Math.round((sw * H) / W));
        const name = `${seg.id}${state.shotNumber ? `-sh${String(state.shotNumber).padStart(2, "0")}` : ""}.png`;
        const file = path.join(input.storyboardDir, name);
        await writeFile(file, await svgToPng(svg));
        storyboard.push({
          sceneNumber: seg.sceneNumber,
          shotNumber: state.shotNumber,
          label: state.shotNumber ? `${seg.label} · záběr ${state.shotNumber}` : seg.label,
          startTimeSeconds: state.start,
          file,
        });
      }
    }

    // Vrstva rozhraní – mění se s titulky, tabulemi a popiskem.
    const ui: FrameSpan[] = [];
    const cuts = [...new Set([seg.startTimeSeconds, seg.endTimeSeconds, ...seg.subtitles.flatMap((c) => [c.start, c.end]), ...seg.boards.flatMap((b) => [b.start, b.end]), ...(seg.caption ? [seg.caption.start, seg.caption.end] : [])])]
      .filter((t) => t >= seg.startTimeSeconds && t <= seg.endTimeSeconds)
      .sort((a, b) => a - b);
    for (let i = 0; i < cuts.length - 1; i++) {
      const s = cuts[i]!;
      const e = cuts[i + 1]!;
      if (e - s < 0.0005 || !overlaps(s, e)) continue;
      const content = uiAt(seg, (s + e) / 2);
      const body = isUiEmpty(content, config.subtitles.burnIn) ? "" : uiLayerBody(W, H, content, uiOpts);
      const file = await writePng(svgDoc(W, H, body), "u");
      const last = ui.at(-1);
      if (last?.file === file && Math.abs(last.end - s) < 0.0005) last.end = e;
      else ui.push({ file, start: s, end: e });
    }

    result.push({
      id: seg.id,
      label: seg.label,
      start: seg.startTimeSeconds,
      end: seg.endTimeSeconds,
      camera: seg.camera,
      fadeInSec: seg.transition.fadeInSec,
      fadeOutSec: seg.transition.fadeOutSec,
      world,
      ui,
    });
  }

  return { segments: result, assets: [...assets.values()], storyboard, frames: written.size };
}

/** Rozložení, ve kterém se plán vykreslí (pro náhledy mimo compose). */
export const layoutForPlan = (plan: Pick<EpisodeVisualPlan, "aspect">, config: VisualConfig): FrameLayout => computeLayout(plan.aspect ?? "16:9", config);

/** Co má být v rozhraní vidět v čase t. */
function uiAt(seg: SegmentPlan, t: number): UiContent {
  return {
    subtitle: seg.subtitles.find((c) => c.start <= t && t < c.end) ?? null,
    boards: seg.boards.filter((b) => b.start <= t && t < b.end),
    caption: seg.caption && seg.caption.start <= t && t < seg.caption.end ? seg.caption : null,
  };
}
