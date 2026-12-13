import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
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
  const genInfo =
    app.generator.mode === "claude" ? `Claude (${app.config.claude.model}, effort ${app.config.claude.effort})` : "šablona (offline)";
  console.log(`▶ Dashboard: http://localhost:${app.config.port}`);
  console.log(`  Generátor scénářů: ${genInfo}`);
  console.log(`  Data: ${app.config.dataDir}`);
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
