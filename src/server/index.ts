import { createReadStream } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SeriesApp } from "../app";
import { RawResponse, readJsonBody, sendError, sendJson } from "./http";
import { buildRouter } from "./routes";

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public");
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

const MEDIA_MIME: Record<string, string> = {
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
  ".vtt": "text/vtt; charset=utf-8",
};

/** Statické soubory z OUTPUT_DIR (audio, video, obrázky, titulky, JSON), s podporou Range kvůli posouvání v přehrávači. */
async function serveMedia(req: IncomingMessage, res: ServerResponse, root: string, rel: string) {
  const file = path.resolve(root, decodeURIComponent(rel));
  const mime = MEDIA_MIME[path.extname(file).toLowerCase()];
  if (!file.startsWith(path.resolve(root) + path.sep) || !mime || file.includes(`${path.sep}.`)) {
    return sendJson(res, 403, { error: { code: "forbidden", message: "Soubor nelze zpřístupnit." } });
  }
  const info = await stat(file).catch(() => null);
  if (!info?.isFile()) return sendJson(res, 404, { error: { code: "not_found", message: "Soubor nenalezen." } });

  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
    if (start > end || start >= info.size) {
      res.writeHead(416, { "content-range": `bytes */${info.size}` });
      return res.end();
    }
    res.writeHead(206, {
      "content-type": mime,
      "content-length": end - start + 1,
      "content-range": `bytes ${start}-${end}/${info.size}`,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
    });
    return createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": mime, "content-length": info.size, "accept-ranges": "bytes", "cache-control": "no-store" });
  createReadStream(file).pipe(res);
}

export async function startServer(app = new SeriesApp()) {
  await app.init();
  const router = buildRouter(app);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (url.pathname.startsWith("/api/")) {
        const match = router.match(req.method ?? "GET", url.pathname);
        if (!match) return sendJson(res, 404, { error: { code: "not_found", message: "Neznámý endpoint." } });
        const body = req.method === "POST" ? await readJsonBody(req) : undefined;
        const result = await match.handler({ params: match.params, query: url.searchParams, body });
        if (result instanceof RawResponse) {
          res.writeHead(200, { "content-type": result.contentType });
          return res.end(result.text);
        }
        return sendJson(res, 200, result);
      }

      // Vygenerované audio a manifesty (OUTPUT_DIR) – pro přehrávač v dashboardu
      if (url.pathname.startsWith("/media/")) return await serveMedia(req, res, app.config.outputDir, url.pathname.slice("/media/".length));

      // Statické soubory dashboardu
      const rel = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      const file = path.resolve(PUBLIC_DIR, rel);
      if (!file.startsWith(PUBLIC_DIR + path.sep)) return sendJson(res, 403, { error: { code: "forbidden", message: "" } });
      const content = await readFile(file).catch(() => null);
      if (!content) return sendJson(res, 404, { error: { code: "not_found", message: "Soubor nenalezen." } });
      res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
      res.end(content);
    } catch (err) {
      sendError(res, err);
    }
  });

  await new Promise<void>((resolve) => server.listen(app.config.port, resolve));
  startAutoClose(app);
  const genInfo =
    app.generator.mode === "claude" ? `Claude (${app.config.claude.model}, effort ${app.config.claude.effort})` : "šablona (offline)";
  console.log(`▶ Dashboard: http://localhost:${app.config.port}`);
  console.log(`  Generátor scénářů: ${genInfo}`);
  console.log(`  Zvukové studio: ${app.tts.silent ? "mock (tiché klipy, offline)" : `${app.tts.name} (${app.config.audio.tts.elevenlabs.modelId})`}`);
  const render = await app.renderer.check();
  console.log(`  Střižna: ${render.ok ? render.detail : `⚠ ${render.detail}`}`);
  console.log(`  Obrázky: ${app.config.images.provider === "local" || !app.config.images.openAiApiKey ? "knihovna" : "knihovna + OpenAI"} (${app.config.images.assetsDir})`);
  console.log(`  Data: ${app.config.dataDir}`);
  console.log(
    app.config.autoCloseCheckSec > 0
      ? `  Automatické uzavírání kol po termínu: kontrola každých ${app.config.autoCloseCheckSec} s`
      : "  Automatické uzavírání kol: vypnuto",
  );
  return server;
}

/** Plánovač: kolo, kterému vypršel čas, se samo uzavře a vznikne z něj další díl. */
function startAutoClose(app: SeriesApp) {
  if (app.config.autoCloseCheckSec <= 0) return;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // generování s Claude může trvat déle než interval
    running = true;
    try {
      const result = await app.closeExpiredRound();
      if (result) {
        console.log(`⏰ Kolo ${result.closedRound.id} vypršelo → ${result.evaluation.outcome}, díl ${result.episode.id}, nové kolo ${result.nextRound.id}`);
      }
    } catch (err) {
      console.error("⏰ Automatické uzavření kola selhalo:", (err as Error).message);
    } finally {
      running = false;
    }
  }, app.config.autoCloseCheckSec * 1000);
  timer.unref();
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
