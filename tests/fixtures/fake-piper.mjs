// Testovací náhrada za Piper TTS: čte text ze stdin, zapíše sinusový WAV 22 050 Hz do --output_file.
// Délka = počet znaků / 14 × length_scale. Argumenty zapíše (JSON řádek) do souboru z FAKE_PIPER_LOG.
import { appendFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const arg = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
let text = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => (text += d));
process.stdin.on("end", () => {
  if (process.env.FAKE_PIPER_LOG) appendFileSync(process.env.FAKE_PIPER_LOG, `${JSON.stringify({ args, text })}\n`);
  if (text.includes("CHYBA")) {
    process.stderr.write("fake piper: chyba modelu\n");
    process.exit(3);
  }
  const sr = 22050;
  const seconds = Math.max(0.4, (text.trim().length / 14) * Number(arg("--length_scale") ?? 1));
  const frames = Math.round(seconds * sr);
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 180 * i) / sr) * 12000), i * 2);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0, "ascii");
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVE", 8, "ascii");
  h.write("fmt ", 12, "ascii");
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sr, 24);
  h.writeUInt32LE(sr * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36, "ascii");
  h.writeUInt32LE(data.length, 40);
  writeFileSync(arg("--output_file"), Buffer.concat([h, data]));
});
