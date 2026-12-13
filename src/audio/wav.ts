/**
 * Minimalistická práce s WAV (PCM 16 bit) bez závislostí: zápis, čtení hlavičky,
 * ticho a spojování klipů. Délka WAV se dá spočítat přesně z hlavičky:
 *   sekundy = bajty dat / (vzorkovací frekvence × kanály × bajty na vzorek)
 */

export interface PcmFormat {
  sampleRate: number;
  channels: number;
  bitsPerSample: 16;
}

export interface WavInfo extends PcmFormat {
  /** Počet vzorků na kanál. */
  frames: number;
  durationSeconds: number;
  /** Surová PCM data (bez hlavičky). */
  data: Buffer;
}

export class WavError extends Error {
  override readonly name = "WavError";
}

export const monoFormat = (sampleRate: number): PcmFormat => ({ sampleRate, channels: 1, bitsPerSample: 16 });

const bytesPerFrame = (f: PcmFormat) => f.channels * (f.bitsPerSample / 8);

/** Zabalí surová PCM data (signed 16-bit little-endian) do WAV kontejneru. */
export function encodeWav(pcm: Buffer, format: PcmFormat): Buffer {
  const header = Buffer.alloc(44);
  const blockAlign = bytesPerFrame(format);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // velikost fmt chunku
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(format.channels, 22);
  header.writeUInt32LE(format.sampleRate, 24);
  header.writeUInt32LE(format.sampleRate * blockAlign, 28); // byte rate
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(format.bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

/** Přečte WAV (prochází chunky, takže zvládne i soubory s LIST/fact chunky). */
export function parseWav(buf: Buffer): WavInfo {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    throw new WavError("Soubor není WAV (chybí RIFF/WAVE hlavička).");
  }
  let offset = 12;
  let fmt: PcmFormat | null = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    let size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      const audioFormat = buf.readUInt16LE(body);
      const bits = buf.readUInt16LE(body + 14);
      if (audioFormat !== 1 || bits !== 16) throw new WavError(`Podporován je jen PCM 16 bit (formát ${audioFormat}, ${bits} bit).`);
      fmt = { channels: buf.readUInt16LE(body + 2), sampleRate: buf.readUInt32LE(body + 4), bitsPerSample: 16 };
    } else if (id === "data") {
      if (!fmt) throw new WavError("Chunk 'data' je před 'fmt '.");
      // Streamované WAV mívají velikost 0 nebo 0xFFFFFFFF – pak platí „do konce souboru“.
      if (size === 0 || size === 0xffffffff || body + size > buf.length) size = buf.length - body;
      size -= size % bytesPerFrame(fmt);
      const frames = size / bytesPerFrame(fmt);
      return { ...fmt, frames, durationSeconds: frames / fmt.sampleRate, data: buf.subarray(body, body + size) };
    }
    offset = body + size + (size % 2); // chunky jsou zarovnané na sudé bajty
  }
  throw new WavError("WAV neobsahuje chunk 'data'.");
}

export const silencePcm = (frames: number, format: PcmFormat) => Buffer.alloc(Math.max(0, Math.round(frames)) * bytesPerFrame(format));

/** Spojí kusy PCM (stejného formátu) do jednoho WAV. */
export function concatPcmToWav(parts: Buffer[], format: PcmFormat): Buffer {
  return encodeWav(Buffer.concat(parts), format);
}

export const sameFormat = (a: PcmFormat, b: PcmFormat) =>
  a.sampleRate === b.sampleRate && a.channels === b.channels && a.bitsPerSample === b.bitsPerSample;

export const secondsToFrames = (seconds: number, sampleRate: number) => Math.round(seconds * sampleRate);
export const framesToSeconds = (frames: number, sampleRate: number) => Math.round((frames / sampleRate) * 1000) / 1000;
