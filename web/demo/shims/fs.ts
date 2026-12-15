"use strict";
// `node:fs` + `node:fs/promises` pro prohlížeč: souborový systém v paměti.
// Běhová data (data/runtime/**) se navíc průběžně ukládají do IndexedDB, takže ukázka
// na GitHub Pages si pamatuje hlasy, díly i vygenerované audio i po obnovení stránky.
import { Buffer } from "buffer";
import { dirname, resolve } from "./path";

type Data = Uint8Array;
const files = new Map<string, Data>();
const dirs = new Set<string>(["/"]);
/** Zvyšuje se při každé změně souboru – podle toho se obnovují blob URL v přehrávačích. */
const versions = new Map<string, number>();
let version = 0;

const enoent = (p: string, op: string) => Object.assign(new Error(`ENOENT: no such file or directory, ${op} '${p}'`), { code: "ENOENT" });
const toData = (data: string | Uint8Array | ArrayBufferView) =>
  typeof data === "string"
    ? new TextEncoder().encode(data)
    : data instanceof Uint8Array
      ? new Uint8Array(data) // kopie – volající může buffer dál měnit
      : new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
const encodingOf = (opt: unknown) => (typeof opt === "string" ? opt : (opt as { encoding?: string } | undefined)?.encoding);

function mkdirp(p: string) {
  for (let d = p; d !== "/" && !dirs.has(d); d = dirname(d)) dirs.add(d);
}

// ── persistence (IndexedDB) ──────────────────────────────────────────────────

let persistPrefix: string | null = null;
let db: IDBDatabase | null = null;
let queue: Promise<void> = Promise.resolve();
const STORE = "files";

function idb<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return new Promise((ok, fail) => {
    if (!db) return ok(undefined);
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => ok(req ? req.result : undefined);
    tx.onerror = () => fail(tx.error);
  });
}
const persisted = (p: string) => persistPrefix !== null && (p === persistPrefix || p.startsWith(`${persistPrefix}/`));
function persistPut(p: string, data: Data) {
  if (persisted(p)) queue = queue.then(() => idb("readwrite", (s) => s.put(data, p))).then(() => undefined, console.error);
}
function persistDelete(p: string) {
  if (persisted(p)) queue = queue.then(() => idb("readwrite", (s) => s.delete(p))).then(() => undefined, console.error);
}

/** Otevře IndexedDB a načte z ní uložené soubory pod `prefix` (běhová data aplikace). */
export async function hydrate(prefix: string, dbName = "hcoffside-demo"): Promise<void> {
  persistPrefix = resolve(prefix);
  if (typeof indexedDB === "undefined") return;
  db = await new Promise<IDBDatabase>((ok, fail) => {
    const req = indexedDB.open(dbName, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  }).catch(() => null);
  if (!db) return;
  const keys = ((await idb("readonly", (s) => s.getAllKeys())) ?? []) as string[];
  const values = ((await idb("readonly", (s) => s.getAll())) ?? []) as Data[];
  keys.forEach((k, i) => {
    files.set(k, values[i]!);
    versions.set(k, ++version);
    mkdirp(dirname(k));
  });
}

/** Počká, až se všechny změny zapíšou do IndexedDB. */
export const flush = () => queue;

/** Přímý přístup k souboru (pro přehrávače v dashboardu). */
export function peek(p: string): { data: Data; version: number } | null {
  const abs = resolve(p);
  const data = files.get(abs);
  return data ? { data, version: versions.get(abs) ?? 0 } : null;
}

// ── synchronní API ───────────────────────────────────────────────────────────

export function existsSync(p: string): boolean {
  const abs = resolve(p);
  return files.has(abs) || dirs.has(abs);
}

export function readFileSync(p: string, opt?: unknown): string | Buffer {
  const abs = resolve(p);
  const data = files.get(abs);
  if (!data) throw enoent(abs, "open");
  return encodingOf(opt) ? new TextDecoder().decode(data) : Buffer.from(data);
}

export function writeFileSync(p: string, data: string | Uint8Array): void {
  const abs = resolve(p);
  mkdirp(dirname(abs));
  const d = toData(data);
  files.set(abs, d);
  versions.set(abs, ++version);
  persistPut(abs, d);
}

export function statSync(p: string) {
  const abs = resolve(p);
  const data = files.get(abs);
  if (!data && !dirs.has(abs)) throw enoent(abs, "stat");
  return { size: data?.length ?? 0, isFile: () => Boolean(data), isDirectory: () => !data };
}

export function mkdirSync(p: string): void {
  mkdirp(resolve(p));
}

// ── asynchronní API (node:fs/promises) ───────────────────────────────────────

export async function readFile(p: string, opt?: unknown) {
  return readFileSync(p, opt);
}
export async function writeFile(p: string, data: string | Uint8Array) {
  writeFileSync(p, data);
}
export async function mkdir(p: string, _opts?: unknown) {
  mkdirp(resolve(p));
}

export async function rm(p: string, opts: { recursive?: boolean; force?: boolean } = {}) {
  const abs = resolve(p);
  if (files.delete(abs)) {
    versions.delete(abs);
    persistDelete(abs);
    return;
  }
  if (!dirs.has(abs)) {
    if (opts.force) return;
    throw enoent(abs, "rm");
  }
  const prefix = `${abs}/`;
  for (const f of [...files.keys()]) {
    if (f.startsWith(prefix)) {
      files.delete(f);
      versions.delete(f);
      persistDelete(f);
    }
  }
  for (const d of [...dirs]) if (d === abs || d.startsWith(prefix)) dirs.delete(d);
}

export async function rename(from: string, to: string) {
  const a = resolve(from);
  const b = resolve(to);
  const data = files.get(a);
  if (data) {
    files.delete(a);
    versions.delete(a);
    persistDelete(a);
    writeFileSync(b, data);
    return;
  }
  if (!dirs.has(a)) throw enoent(a, "rename");
  const prefix = `${a}/`;
  for (const [f, d] of [...files]) {
    if (!f.startsWith(prefix)) continue;
    files.delete(f);
    persistDelete(f);
    writeFileSync(b + f.slice(a.length), d);
  }
  for (const d of [...dirs]) if (d === a || d.startsWith(prefix)) dirs.delete(d);
  mkdirp(b);
}

export async function readdir(p: string): Promise<string[]> {
  const abs = resolve(p);
  if (!dirs.has(abs)) throw enoent(abs, "scandir");
  const prefix = abs === "/" ? "/" : `${abs}/`;
  const names = new Set<string>();
  for (const f of [...files.keys(), ...dirs]) {
    if (f.startsWith(prefix) && f !== abs) names.add(f.slice(prefix.length).split("/")[0]!);
  }
  return [...names].sort();
}

export async function stat(p: string) {
  const abs = resolve(p);
  const data = files.get(abs);
  if (!data && !dirs.has(abs)) throw enoent(abs, "stat");
  return { size: data?.length ?? 0, isFile: () => Boolean(data), isDirectory: () => !data };
}

export async function open(p: string, flags?: string) {
  const abs = resolve(p);
  // "wx" = vytvořit, jen pokud neexistuje (zámek pipeline)
  if (flags === "wx" && files.has(abs)) throw Object.assign(new Error(`EEXIST: file already exists, open '${abs}'`), { code: "EEXIST" });
  if (flags === "wx") writeFileSync(abs, "");
  return {
    writeFile: async (data: string | Uint8Array) => writeFileSync(abs, data),
    readFile: async (opt?: unknown) => readFileSync(abs, opt),
    sync: async () => undefined,
    close: async () => undefined,
  };
}

export async function copyFile(from: string, to: string) {
  const data = files.get(resolve(from));
  if (!data) throw enoent(resolve(from), "copyfile");
  writeFileSync(to, data);
}

let tmpCounter = 0;
export async function mkdtemp(prefix: string): Promise<string> {
  const dir = `${prefix}${Date.now().toString(36)}${(tmpCounter++).toString(36)}`;
  await mkdir(dir);
  return dir;
}

/** Demo nemá spustitelné soubory – chmod nic nedělá. */
export async function chmod(_p: string, _mode: number): Promise<void> {}

export const promises = { readFile, writeFile, mkdir, mkdtemp, chmod, rm, rename, readdir, stat, open, copyFile };
export default { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, promises };
