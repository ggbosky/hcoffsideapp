import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Character, Expression, Location, TimeOfDay } from "../domain";
import { expressionFallbacks } from "./expressions";
import { imageSize, svgToPng } from "./raster";
import { builtinBackgroundSvg, builtinCharacterSvg } from "./svg";

/*
 * Vizuální knihovna (VISUAL_ASSETS_DIR, výchozí ./assets):
 *
 *   assets/backgrounds/<lokace>.png              pozadí 16:9 (volitelně <lokace>--night.png apod.)
 *   assets/characters/<postava>/<výraz>.png      průhledné PNG celé postavy: neutral, talking, surprised, tired…
 *
 * Cesty lze přepsat v datech (world.locations[].visual, characters[].visual.expressions).
 */

/** library = soubor z knihovny, generated = vygenerováno službou, builtin = vestavěná kresba (art/), placeholder = nouzový obrázek. */
export type AssetSource = "library" | "generated" | "builtin" | "placeholder";

export interface ResolvedAsset {
  kind: "background" | "character";
  /** Např. "zimni-stadion@night" nebo "trener-bohous:talking". */
  key: string;
  file: string;
  source: AssetSource;
  width: number;
  height: number;
  note: string | null;
}

export interface BackgroundRequest {
  locationId: string;
  location: Location | null;
  timeOfDay: TimeOfDay | null;
}

export interface CharacterRequest {
  characterId: string;
  character: Character | null;
  expression: Expression;
  /** Lip-sync: mluvčí mezi slabikami (zavřená pusa). V knihovně `talking-closed.png`; bez něj se použije `talking`. */
  mouthClosed?: boolean;
}

/** Adapter: odkud se berou obrázky pozadí a postav. */
export interface VisualAssetProvider {
  readonly name: string;
  /** Upozornění z posledních běhů (chybějící soubory, selhání generování…). */
  readonly warnings: string[];
  background(req: BackgroundRequest): Promise<ResolvedAsset>;
  character(req: CharacterRequest): Promise<ResolvedAsset>;
}

const IMAGE_EXT = [".png", ".jpg", ".jpeg"];

export interface LocalAssetOptions {
  /** Kořen knihovny obrázků. */
  assetsDir: string;
  /** Kam ukládat PNG z vestavěné kresby (cache, např. OUTPUT_DIR/.visual-cache). */
  placeholderDir: string;
}

/**
 * Lokální knihovna obrázků. Když obrázek chybí, nakreslí se vestavěná kresba (art/): ručně navržené
 * postavy a lokace seriálu, jinak obecná postava / pozadí z palety. Render tak nikdy nespadne
 * a video vypadá dobře i bez jediného souboru v knihovně.
 */
export class LocalAssetProvider implements VisualAssetProvider {
  readonly name = "local";
  readonly warnings: string[] = [];
  private readonly pending = new Map<string, Promise<ResolvedAsset>>();

  constructor(readonly opts: LocalAssetOptions) {}

  /** Jen hledá v knihovně (bez zástupného obrázku). */
  findBackground(req: BackgroundRequest): string | null {
    const v = req.location?.visual;
    const candidates = [
      req.timeOfDay ? v?.variants[req.timeOfDay] : undefined,
      ...(req.timeOfDay ? IMAGE_EXT.map((e) => `backgrounds/${req.locationId}--${req.timeOfDay}${e}`) : []),
      v?.background ?? undefined,
      ...IMAGE_EXT.map((e) => `backgrounds/${req.locationId}${e}`),
    ];
    return this.firstExisting(candidates);
  }

  /** Hledá obrázek postavy; `exact` = jen požadovaný výraz, jinak i náhradní (talking → happy → neutral…). */
  findCharacter(req: CharacterRequest, exact = false): { file: string; expression: Expression } | null {
    if (req.mouthClosed && req.expression === "talking") {
      const closed = this.firstExisting(IMAGE_EXT.map((e) => `characters/${req.characterId}/talking-closed${e}`));
      if (closed) return { file: closed, expression: "talking" };
    }
    const chain = exact ? [req.expression] : expressionFallbacks(req.expression);
    for (const expression of chain) {
      const file = this.firstExisting([
        req.character?.visual.expressions[expression],
        ...IMAGE_EXT.map((e) => `characters/${req.characterId}/${expression}${e}`),
      ]);
      if (file) return { file, expression };
    }
    return null;
  }

  background(req: BackgroundRequest): Promise<ResolvedAsset> {
    const key = `${req.locationId}@${req.timeOfDay ?? "-"}`;
    return this.once(key, async () => {
      const file = this.findBackground(req);
      if (file) return describe("background", key, file, "library", null);
      const svg = builtinBackgroundSvg(req.location, req.locationId);
      return describe("background", key, await this.cached(svg), "builtin", "vestavěná kresba");
    });
  }

  character(req: CharacterRequest): Promise<ResolvedAsset> {
    const closed = !!req.mouthClosed && req.expression === "talking";
    const key = `${req.characterId}:${req.expression}${closed ? ":closed" : ""}`;
    return this.once(key, async () => {
      const found = this.findCharacter(req);
      if (found) {
        const note = found.expression === req.expression ? null : `výraz „${req.expression}“ chybí, použit „${found.expression}“`;
        return describe("character", key, found.file, "library", note);
      }
      const svg = builtinCharacterSvg(req.character, req.characterId, req.expression, closed);
      return describe("character", key, await this.cached(svg), "builtin", "vestavěná kresba");
    });
  }

  /** Absolutní cesta v knihovně (relativní cesta z dat nesmí ven z knihovny). */
  resolvePath(rel: string): string {
    const root = path.resolve(this.opts.assetsDir);
    const abs = path.resolve(root, rel);
    if (!abs.startsWith(root + path.sep)) throw new Error(`Cesta „${rel}“ míří mimo vizuální knihovnu.`);
    return abs;
  }

  private firstExisting(candidates: (string | null | undefined)[]): string | null {
    for (const rel of candidates) {
      if (!rel) continue;
      const abs = this.resolvePath(rel);
      if (existsSync(abs)) return abs;
    }
    return null;
  }

  private async cached(svg: string): Promise<string> {
    const hash = createHash("sha256").update(svg).digest("hex").slice(0, 24);
    const file = path.join(this.opts.placeholderDir, `${hash}.png`);
    if (!existsSync(file)) {
      await mkdir(this.opts.placeholderDir, { recursive: true });
      await writeFile(file, await svgToPng(svg));
    }
    return file;
  }

  private warn(message: string) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  private once(key: string, fn: () => Promise<ResolvedAsset>): Promise<ResolvedAsset> {
    let p = this.pending.get(key);
    if (!p) {
      p = fn();
      this.pending.set(key, p);
    }
    return p;
  }
}

export async function describe(kind: ResolvedAsset["kind"], key: string, file: string, source: AssetSource, note: string | null): Promise<ResolvedAsset> {
  const { width, height } = imageSize(await readFile(file));
  return { kind, key, file, source, width, height, note };
}
