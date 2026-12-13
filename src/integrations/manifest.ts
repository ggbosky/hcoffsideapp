import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

/** Zapíše JSON manifest do výstupního adresáře dílu a vrátí jeho cestu. */
export async function writeManifest(dir: string, name: string, data: unknown): Promise<string> {
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  return file;
}
