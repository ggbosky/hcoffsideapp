import { open } from "node:fs/promises";

/*
 * Přečte z MP4 délku a stopy (box „moov“) bez ffprobe – stačí na ověření výsledku renderu.
 */

export interface Mp4Track {
  /** vide = video, soun = zvuk, sbtl/text = titulky */
  handler: string;
  codec: string | null;
  durationSeconds: number;
  width: number | null;
  height: number | null;
}

export interface Mp4Info {
  durationSeconds: number;
  tracks: Mp4Track[];
  sizeBytes: number;
}

export async function probeMp4(file: string): Promise<Mp4Info> {
  const fh = await open(file, "r");
  try {
    const { size } = await fh.stat();
    let offset = 0;
    while (offset + 8 <= size) {
      const head = Buffer.alloc(16);
      await fh.read(head, 0, 16, offset);
      let boxSize = head.readUInt32BE(0);
      const type = head.toString("latin1", 4, 8);
      let headerLen = 8;
      if (boxSize === 1) {
        boxSize = Number(head.readBigUInt64BE(8));
        headerLen = 16;
      } else if (boxSize === 0) boxSize = size - offset;
      if (boxSize < headerLen) break;
      if (type === "moov") {
        const moov = Buffer.alloc(boxSize - headerLen);
        await fh.read(moov, 0, moov.length, offset + headerLen);
        return { ...parseMoov(moov), sizeBytes: size };
      }
      offset += boxSize;
    }
    throw new Error(`${file}: MP4 neobsahuje box „moov“ (neúplný soubor?).`);
  } finally {
    await fh.close();
  }
}

function* boxes(buf: Buffer, start = 0, end = buf.length): Generator<{ type: string; body: Buffer }> {
  let o = start;
  while (o + 8 <= end) {
    let size = buf.readUInt32BE(o);
    const type = buf.toString("latin1", o + 4, o + 8);
    let header = 8;
    if (size === 1) {
      size = Number(buf.readBigUInt64BE(o + 8));
      header = 16;
    } else if (size === 0) size = end - o;
    if (size < header || o + size > end) return;
    yield { type, body: buf.subarray(o + header, o + size) };
    o += size;
  }
}

const child = (buf: Buffer, type: string) => {
  for (const b of boxes(buf)) if (b.type === type) return b.body;
  return null;
};

/** mvhd/mdhd: [časová základna, délka] */
function timing(body: Buffer): { timescale: number; duration: number } {
  const v1 = body[0] === 1;
  return v1
    ? { timescale: body.readUInt32BE(20), duration: Number(body.readBigUInt64BE(24)) }
    : { timescale: body.readUInt32BE(12), duration: body.readUInt32BE(16) };
}

function parseMoov(moov: Buffer): Omit<Mp4Info, "sizeBytes"> {
  const mvhd = child(moov, "mvhd");
  if (!mvhd) throw new Error("MP4 bez mvhd.");
  const t = timing(mvhd);
  const tracks: Mp4Track[] = [];
  for (const b of boxes(moov)) {
    if (b.type !== "trak") continue;
    const tkhd = child(b.body, "tkhd");
    const mdia = child(b.body, "mdia");
    if (!mdia) continue;
    const mdhd = child(mdia, "mdhd");
    const hdlr = child(mdia, "hdlr");
    const stsd = child(child(child(mdia, "minf") ?? Buffer.alloc(0), "stbl") ?? Buffer.alloc(0), "stsd");
    const mt = mdhd ? timing(mdhd) : { timescale: 1, duration: 0 };
    let width: number | null = null;
    let height: number | null = null;
    if (tkhd) {
      const off = tkhd[0] === 1 ? 88 : 76;
      if (tkhd.length >= off + 8) {
        width = tkhd.readUInt32BE(off) / 65536 || null;
        height = tkhd.readUInt32BE(off + 4) / 65536 || null;
      }
    }
    tracks.push({
      handler: hdlr ? hdlr.toString("latin1", 8, 12) : "?",
      codec: stsd && stsd.length >= 16 ? stsd.toString("latin1", 12, 16) : null,
      durationSeconds: mt.duration / mt.timescale,
      width,
      height,
    });
  }
  return { durationSeconds: t.duration / t.timescale, tracks };
}
