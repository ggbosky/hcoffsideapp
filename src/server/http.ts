import type { IncomingMessage, ServerResponse } from "node:http";
import { ZodError, z } from "zod";
import { AppError } from "../shared/errors";
import { ScriptGenerationError } from "../script-generator";

export interface RequestContext {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  /** Hlavičky požadavku (malá písmena) – např. x-ingest-token pro webhook. */
  headers?: Record<string, string | string[] | undefined>;
}

/** Handler vrací data (→ JSON), nebo RawResponse pro jiné typy odpovědí (např. Markdown). */
export type Handler = (req: RequestContext) => Promise<unknown>;
export class RawResponse {
  constructor(
    readonly contentType: string,
    readonly text: string,
  ) {}
}
export const raw = (contentType: string, text: string) => new RawResponse(contentType, text);

interface Route {
  method: string;
  regex: RegExp;
  keys: string[];
  handler: Handler;
}

/** Minimalistický router bez závislostí: "/api/rounds/:id/votes" → regex s parametry. */
export class Router {
  private readonly routes: Route[] = [];

  add(method: string, pattern: string, handler: Handler): this {
    const keys: string[] = [];
    const regex = new RegExp(
      `^${pattern.replace(/:([a-zA-Z]+)/g, (_, key: string) => {
        keys.push(key);
        return "([^/]+)";
      })}/?$`,
    );
    this.routes.push({ method, regex, keys, handler });
    return this;
  }
  get(p: string, h: Handler) {
    return this.add("GET", p, h);
  }
  post(p: string, h: Handler) {
    return this.add("POST", p, h);
  }

  match(method: string, pathname: string): { handler: Handler; params: Record<string, string> } | null {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1]!)]));
      return { handler: r.handler, params };
    }
    return null;
  }
}

const MAX_BODY = 1_000_000;

export async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new AppError("Tělo požadavku je příliš velké.", 413, "payload_too_large");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AppError("Tělo požadavku není validní JSON.", 400, "invalid_json");
  }
}

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(data));
}

/** Převede chybu na HTTP status a JSON tělo (sdílí server i ukázka v prohlížeči). */
export function errorPayload(err: unknown): { status: number; body: { error: { code: string; message: string } } } {
  const body = (code: string, message: string) => ({ error: { code, message } });
  if (err instanceof AppError) return { status: err.status, body: body(err.code, err.message) };
  if (err instanceof ZodError) return { status: 400, body: body("validation_error", z.prettifyError(err)) };
  if (err instanceof ScriptGenerationError) return { status: 502, body: body("script_generation_failed", err.message) };
  console.error(err);
  return { status: 500, body: body("internal_error", (err as Error)?.message ?? "Neznámá chyba") };
}

export function sendError(res: ServerResponse, err: unknown): void {
  const { status, body } = errorPayload(err);
  sendJson(res, status, body);
}
