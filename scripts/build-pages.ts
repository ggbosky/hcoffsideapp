/**
 * Sestaví ukázku pro GitHub Pages: dashboard + celá aplikace v prohlížeči (bez serveru).
 *
 *   npm run build:pages   →  index.html (kořen repozitáře), site/app.js, site/styles.css, site/demo.js, .nojekyll
 *
 * GitHub Pages servíruje kořen větve, takže stačí výsledek commitnout a pushnout.
 */
import { build, type Plugin } from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHIMS = path.join(ROOT, "web/demo/shims");
const SITE = path.join(ROOT, "site");

/** Node moduly → náhrady pro prohlížeč. */
const SHIM_MAP: Record<string, string> = {
  "node:fs": "fs.ts",
  "node:fs/promises": "fs.ts",
  "node:path": "path.ts",
  "node:crypto": "crypto.ts",
  "node:child_process": "child-process.ts",
  "node:util": "util.ts",
  "node:module": "module.ts",
  "node:os": "os.ts",
  "@resvg/resvg-js": "resvg.ts",
  "@anthropic-ai/sdk": "anthropic-sdk.ts",
  "@anthropic-ai/sdk/helpers/beta/zod": "anthropic-sdk.ts",
};

const browserShims: Plugin = {
  name: "browser-shims",
  setup(b) {
    b.onResolve({ filter: /^(node:|@anthropic-ai\/sdk|@resvg\/resvg-js$)/ }, (args) => {
      const shim = SHIM_MAP[args.path];
      if (!shim) return { errors: [{ text: `Modul ${args.path} nemá v ukázce náhradu (web/demo/shims).` }] };
      return { path: path.join(SHIMS, shim) };
    });
  },
};

async function main() {
  await mkdir(SITE, { recursive: true });
  const result = await build({
    entryPoints: [path.join(ROOT, "web/demo/main.ts")],
    outfile: path.join(SITE, "demo.js"),
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    minify: true,
    legalComments: "none",
    plugins: [browserShims],
    inject: [path.join(SHIMS, "globals.ts")],
    logLevel: "warning",
    metafile: true,
  });
  const size = Object.values(result.metafile.outputs)[0]?.bytes ?? 0;

  await copyFile(path.join(ROOT, "public/app.js"), path.join(SITE, "app.js"));
  await copyFile(path.join(ROOT, "public/styles.css"), path.join(SITE, "styles.css"));

  const html = (await readFile(path.join(ROOT, "public/index.html"), "utf8"))
    .replace('href="styles.css"', 'href="site/styles.css"')
    .replace('<script src="app.js" type="module"></script>', '<script src="site/demo.js"></script>\n    <script src="site/app.js" type="module"></script>')
    .replace(
      '<nav class="tabs"',
      `<div class="demo-banner" title="Scénáře píše offline šablona, zvukové studio dělá tiché zástupné klipy. Claude, ElevenLabs a render videa (FFmpeg) běží v PC verzi.">🧪 Ukázka v prohlížeči – data jsou jen u tebe · offline šablona a tiché hlasy · video renderuje jen PC verze</div>
    <nav class="tabs"`,
    );
  if (!html.includes("demo-banner")) throw new Error("public/index.html: nenalezen <nav class=\"tabs\"> – uprav build-pages.ts");
  if (!html.includes("site/demo.js")) throw new Error("public/index.html: nenalezen <script src=\"app.js\"> – uprav build-pages.ts");
  await writeFile(
    path.join(ROOT, "index.html"),
    html.replace("<!doctype html>", "<!doctype html>\n<!-- Vygenerováno: npm run build:pages (zdroj: public/index.html). Needitovat ručně. -->"),
  );
  await writeFile(path.join(ROOT, ".nojekyll"), "");
  console.log(`✔ GitHub Pages: index.html + site/ (demo.js ${(size / 1024).toFixed(0)} kB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
