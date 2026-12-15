import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";

/*
 * Piper TTS (https://github.com/rhasspy/piper, MIT) + český hlas cs_CZ-jirka-medium (CC0).
 * Instalace = stažení oficiální binárky pro daný systém a hlasového modelu do tools/piper.
 * Používá curl a tar, které jsou ve Windows 10+, macOS i Linuxu.
 */

export const PIPER_RELEASE = "2023.11.14-2";
const RELEASE_URL = `https://github.com/rhasspy/piper/releases/download/${PIPER_RELEASE}`;
const VOICES_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0";

/** Hlasové modely, které umí instalátor stáhnout (jazyk/kraj/jméno/kvalita). */
export const KNOWN_VOICES: Record<string, string> = {
  "cs_CZ-jirka-medium": "cs/cs_CZ/jirka/medium",
  "cs_CZ-jirka-low": "cs/cs_CZ/jirka/low",
  "sk_SK-lili-medium": "sk/sk_SK/lili/medium",
};

export function piperAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string | null {
  if (platform === "win32") return arch === "x64" ? "piper_windows_amd64.zip" : null;
  if (platform === "linux") return arch === "x64" ? "piper_linux_x86_64.tar.gz" : arch === "arm64" ? "piper_linux_aarch64.tar.gz" : null;
  if (platform === "darwin") return arch === "arm64" ? "piper_macos_aarch64.tar.gz" : "piper_macos_x64.tar.gz";
  return null;
}

export function piperExecutable(dir: string, platform: NodeJS.Platform = process.platform): string {
  return path.join(dir, "piper", platform === "win32" ? "piper.exe" : "piper");
}

export function voiceModelPath(dir: string, model: string): string {
  return path.join(dir, "voices", `${model}.onnx`);
}

export interface PiperStatus {
  dir: string;
  installed: boolean;
  executable: string;
  executableFound: boolean;
  model: string;
  modelPath: string;
  modelFound: boolean;
  /** Lze stáhnout automaticky (známá platforma i hlas). */
  canInstall: boolean;
  asset: string | null;
}

export function piperStatus(dir: string, model: string): PiperStatus {
  const executable = piperExecutable(dir);
  const modelPath = voiceModelPath(dir, model);
  const executableFound = existsSync(executable);
  const modelFound = existsSync(modelPath) && existsSync(`${modelPath}.json`);
  const asset = piperAsset();
  return {
    dir,
    installed: executableFound && modelFound,
    executable,
    executableFound,
    model,
    modelPath,
    modelFound,
    canInstall: asset !== null && model in KNOWN_VOICES,
    asset,
  };
}

export interface InstallOptions {
  dir: string;
  models: string[];
  log?: (msg: string) => void;
  /** Pro testy: náhrada za spouštění curl/tar. */
  run?: (cmd: string, args: string[], cwd: string) => Promise<void>;
}

/** Stáhne Piper a hlasové modely (co už je stažené, přeskočí). */
export async function installPiper(opts: InstallOptions): Promise<PiperStatus> {
  const log = opts.log ?? (() => undefined);
  const run = opts.run ?? runCommand;
  const dir = path.resolve(opts.dir);
  await mkdir(path.join(dir, "voices"), { recursive: true });

  const exe = piperExecutable(dir);
  if (!existsSync(exe)) {
    const asset = piperAsset();
    if (!asset) throw new Error(`Piper nemá hotovou binárku pro ${process.platform}/${process.arch}.`);
    const archive = path.join(dir, asset);
    log(`Stahuji Piper ${PIPER_RELEASE} (${asset})…`);
    await run("curl", ["-fL", "--retry", "3", "-o", archive, `${RELEASE_URL}/${asset}`], dir);
    log("Rozbaluji…");
    await run("tar", ["-xf", archive], dir);
    await rm(archive, { force: true });
    if (!existsSync(exe)) throw new Error(`Po rozbalení chybí ${exe}.`);
    if (process.platform !== "win32") await chmod(exe, 0o755);
  } else log("Piper už je stažený.");

  for (const model of opts.models) {
    const rel = KNOWN_VOICES[model];
    if (!rel) throw new Error(`Neznámý hlas „${model}“ – známé: ${Object.keys(KNOWN_VOICES).join(", ")}.`);
    const onnx = voiceModelPath(dir, model);
    for (const [file, url] of [
      [onnx, `${VOICES_URL}/${rel}/${model}.onnx`],
      [`${onnx}.json`, `${VOICES_URL}/${rel}/${model}.onnx.json`],
    ] as const) {
      if (existsSync(file) && (await stat(file)).size > 0) continue;
      log(`Stahuji hlas ${path.basename(file)}…`);
      await run("curl", ["-fL", "--retry", "3", "-o", file, url], dir);
    }
  }
  const status = piperStatus(dir, opts.models[0] ?? "cs_CZ-jirka-medium");
  log(status.installed ? "Hotovo – české hlasy jsou připravené." : "Instalace není kompletní.");
  return status;
}

function runCommand(cmd: string, args: string[], cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "ignore", "pipe"], windowsHide: true });
    let err = "";
    child.stderr.on("data", (d: Buffer) => {
      err = (err + d.toString("utf8")).slice(-1500);
    });
    child.on("error", (e) => reject(new Error(`${cmd} nejde spustit: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} skončil s kódem ${code}: ${err.trim().split("\n").pop() ?? ""}`))));
  });
}
