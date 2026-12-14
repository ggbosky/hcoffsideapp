"use strict";
// Minimální POSIX `node:path` pro prohlížeč (ukázka na GitHub Pages).
declare const process: { cwd(): string };

export const sep = "/";
export const delimiter = ":";

export function normalize(p: string): string {
  const abs = p.startsWith("/");
  const out: string[] = [];
  for (const s of p.split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") {
      if (out.length && out.at(-1) !== "..") out.pop();
      else if (!abs) out.push("..");
    } else out.push(s);
  }
  const joined = out.join("/");
  return abs ? `/${joined}` : joined || ".";
}

export function resolve(...parts: string[]): string {
  let r = "";
  for (let i = parts.length - 1; i >= -1 && !r.startsWith("/"); i--) {
    const p = i >= 0 ? parts[i] : process.cwd();
    if (p) r = r ? `${p}/${r}` : p;
  }
  return normalize(r);
}

export const join = (...parts: string[]) => normalize(parts.filter(Boolean).join("/"));
export const isAbsolute = (p: string) => p.startsWith("/");

export function dirname(p: string): string {
  const n = normalize(p);
  const i = n.lastIndexOf("/");
  if (i < 0) return ".";
  return i === 0 ? "/" : n.slice(0, i);
}

export function basename(p: string, ext?: string): string {
  const b = normalize(p).split("/").pop() ?? "";
  return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b;
}

export function extname(p: string): string {
  const b = basename(p);
  const i = b.lastIndexOf(".");
  return i > 0 ? b.slice(i) : "";
}

export function relative(from: string, to: string): string {
  const f = resolve(from).split("/").filter(Boolean);
  const t = resolve(to).split("/").filter(Boolean);
  let i = 0;
  while (i < f.length && i < t.length && f[i] === t[i]) i++;
  return [...Array<string>(f.length - i).fill(".."), ...t.slice(i)].join("/");
}

const path = { sep, delimiter, normalize, resolve, join, isAbsolute, dirname, basename, extname, relative } as Record<string, unknown>;
path.posix = path;
export const posix = path;
export default path;
