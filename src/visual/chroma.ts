import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runFfmpeg } from "../renderer/ffmpeg";

/*
 * Klíčování zeleného pozadí (generátory obrázků bez průhlednosti kreslí postavu na #00FF00):
 *   1. FFmpeg: colorkey + despill → RGBA pixely,
 *   2. ořez na obrys postavy (+ malý okraj), aby postava v obraze nebyla zmenšená prázdnými okraji,
 *   3. FFmpeg: zpět do PNG s průhledností.
 */
export async function keyGreenScreen(ffmpegPath: string, image: Buffer, opts: { similarity?: number; blend?: number; pad?: number } = {}): Promise<Buffer> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hc-key-"));
  try {
    const input = path.join(dir, "in.img");
    await writeFile(input, image);
    const probe = await runFfmpeg(ffmpegPath, ["-hide_banner", "-i", input, "-f", "null", "-"]).catch((e: Error & { stderr?: string }) => ({ stdout: "", stderr: e.message }));
    const m = /, (\d{2,5})x(\d{2,5})/.exec(probe.stderr);
    if (!m) throw new Error("Nelze zjistit rozměry obrázku pro klíčování.");
    const W = Number(m[1]);
    const H = Number(m[2]);
    const raw = path.join(dir, "keyed.rgba");
    const sim = opts.similarity ?? 0.32;
    const blend = opts.blend ?? 0.08;
    await runFfmpeg(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-i", input, "-vf", `format=rgba,colorkey=0x00FF00:${sim}:${blend},despill=type=green`, "-f", "rawvideo", "-pix_fmt", "rgba", raw]);
    const px = await readFile(raw);
    const box = alphaBounds(px, W, H, 24);
    if (!box) throw new Error("Po odklíčování nezbylo nic z postavy (celý obrázek byl zelený).");
    const pad = Math.round(Math.max(box.w, box.h) * (opts.pad ?? 0.02));
    const x = Math.max(0, box.x - pad);
    const y = Math.max(0, box.y - pad);
    const w = Math.min(W - x, box.w + 2 * pad);
    const h = Math.min(H - y, box.h + 2 * pad);
    const out = path.join(dir, "out.png");
    await runFfmpeg(ffmpegPath, ["-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-i", raw, "-vf", `crop=${w}:${h}:${x}:${y}`, "-frames:v", "1", "-pix_fmt", "rgba", out]);
    return await readFile(out);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Obdélník, ve kterém jsou neprůhledné pixely (alfa > prahu). */
export function alphaBounds(rgba: Buffer, w: number, h: number, threshold = 24): { x: number; y: number; w: number; h: number } | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (rgba[row + x * 4 + 3]! > threshold) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}
