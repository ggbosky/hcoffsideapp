import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { FONT } from "./svg";

/*
 * SVG → PNG přes resvg (Rust, předkompilované binárky z npm – bez systémových závislostí).
 * Písmo DejaVu Sans (balíček dejavu-fonts-ttf) má českou diakritiku a dává stejný výsledek
 * na Windows, macOS i v CI; když chybí, použijí se systémová písma.
 */

type ResvgModule = typeof import("@resvg/resvg-js");
let resvg: Promise<ResvgModule> | null = null;
let fontFiles: string[] | null = null;

function fonts(): string[] {
  if (fontFiles) return fontFiles;
  try {
    const require = createRequire(import.meta.url);
    const dir = path.join(path.dirname(require.resolve("dejavu-fonts-ttf/package.json")), "ttf");
    fontFiles = ["DejaVuSans.ttf", "DejaVuSans-Bold.ttf", "DejaVuSans-Oblique.ttf", "DejaVuSans-BoldOblique.ttf"]
      .map((f) => path.join(dir, f))
      .filter((f) => existsSync(f));
  } catch {
    fontFiles = [];
  }
  return fontFiles;
}

export async function svgToPng(svg: string): Promise<Buffer> {
  resvg ??= import("@resvg/resvg-js");
  const { Resvg } = await resvg;
  const files = fonts();
  const r = new Resvg(svg, {
    font: { fontFiles: files, loadSystemFonts: files.length === 0, defaultFontFamily: FONT },
    imageRendering: 0,
    shapeRendering: 2,
    textRendering: 1,
  });
  return r.render().asPng();
}

/** Rozměry PNG nebo JPEG z hlavičky (bez dekódování obrázku). */
export function imageSize(buf: Buffer): { width: number; height: number; type: "png" | "jpeg" } {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47 && buf.toString("ascii", 12, 16) === "IHDR") {
    return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20), type: "png" };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = buf[i + 1]!;
      const len = buf.readUInt16BE(i + 2);
      // SOF0–SOF15 kromě DHT (C4), JPG (C8), DAC (CC)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7), type: "jpeg" };
      }
      i += 2 + len;
    }
  }
  throw new Error("Obrázek není platné PNG ani JPEG.");
}

/** Načte obrázek jako data: URI pro vložení do SVG (s cache – jeden soubor se čte jednou). */
export class ImageCache {
  private readonly cache = new Map<string, Promise<{ href: string; width: number; height: number }>>();

  get(file: string) {
    let hit = this.cache.get(file);
    if (!hit) {
      hit = readFile(file).then((buf) => {
        const { width, height, type } = imageSize(buf);
        return { href: `data:image/${type};base64,${buf.toString("base64")}`, width, height };
      });
      this.cache.set(file, hit);
    }
    return hit;
  }
}
