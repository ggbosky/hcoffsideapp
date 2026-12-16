/**
 * Ukázka na GitHub Pages: celá aplikace běží v prohlížeči.
 *
 * Stejný kód jako server (SeriesApp, hlasování, kasa, generátor scénářů, zvukové studio),
 * jen místo disku je souborový systém v paměti (+ IndexedDB) a místo HTTP serveru
 * zachytáváme `fetch("/api/…")` a voláme stejný router jako server.
 * Režim: šablonový generátor (offline), mock TTS (tiché klipy) a DRY_RUN (publikace nic nenahrává).
 */
import economy from "../../config/economy.json";
import audio from "../../config/audio.json";
import visual from "../../config/visual.json";
import publish from "../../config/publish.json";
import production from "../../config/production.json";
import operations from "../../config/operations.json";
import community from "../../config/community.json";
import storyLibrary from "../../config/story-library.json";
import distribution from "../../config/distribution.json";
import seedCharacters from "../../data/seed/characters.json";
import seedRounds from "../../data/seed/rounds.json";
import seedVoters from "../../data/seed/voters.json";
import seedWorld from "../../data/seed/world.json";
import { flush, hydrate, peek, writeFileSync } from "./shims/fs";

declare global {
  interface Window {
    HCO_DEMO?: { mediaUrl(rel: string): string; outputDir: string };
  }
}

const ROOT = "/app";
const RUNTIME = `${ROOT}/data/runtime`;
const OUTPUT = `${RUNTIME}/output`;

// Soubory, které aplikace čte při startu (konfigurace + seed data).
const bundled: Record<string, unknown> = {
  "config/economy.json": economy,
  "config/audio.json": audio,
  "config/visual.json": visual,
  "config/publish.json": publish,
  "config/production.json": production,
  "config/operations.json": operations,
  "config/community.json": community,
  "config/story-library.json": storyLibrary,
  "config/distribution.json": distribution,
  "data/seed/world.json": seedWorld,
  "data/seed/characters.json": seedCharacters,
  "data/seed/rounds.json": seedRounds,
  "data/seed/voters.json": seedVoters,
};
for (const [rel, data] of Object.entries(bundled)) writeFileSync(`${ROOT}/${rel}`, JSON.stringify(data, null, 2));

const ready = (async () => {
  await hydrate(RUNTIME);
  const [{ SeriesApp }, { loadConfig }, { buildRouter }, http] = await Promise.all([
    import("../../src/app"),
    import("../../src/config"),
    import("../../src/server/routes"),
    import("../../src/server/http"),
  ]);
  const config = loadConfig({
    SCRIPT_GENERATOR: "template",
    TTS_PROVIDER: "mock",
    DATA_DIR: RUNTIME,
    OUTPUT_DIR: OUTPUT,
    DRY_RUN: "true",
  });
  // Render videa potřebuje FFmpeg a nativní resvg – v prohlížeči jen srozumitelná hláška (vizuální plán funguje).
  const unavailable = "Render videa (FFmpeg) běží jen v lokální aplikaci – v ukázce na GitHub Pages je k dispozici vizuální plán dílu.";
  const app = new SeriesApp({
    config,
    renderer: {
      name: "ffmpeg",
      check: async () => ({ ok: false, detail: unavailable }),
      render: async () => {
        throw new Error(unavailable);
      },
    },
  });
  await app.init();
  await flush();

  // Plánovač jako na serveru: kolo po termínu se samo uzavře a vznikne další díl.
  setInterval(() => {
    app.closeExpiredRound({ trigger: "scheduler" }).then(flush, (err: Error) => console.warn("Automatické uzavření kola:", err.message));
  }, 30_000);

  return { router: buildRouter(app), http };
})();

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
  const at = url.pathname.indexOf("/api/");
  if (at < 0) return realFetch(input, init);

  const { router, http } = await ready;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const match = router.match(method, url.pathname.slice(at));
  if (!match) return json(404, { error: { code: "not_found", message: "Neznámý endpoint." } });
  try {
    const body = method === "POST" && typeof init?.body === "string" && init.body ? JSON.parse(init.body) : {};
    const result = await match.handler({ params: match.params, query: url.searchParams, body: method === "POST" ? body : undefined });
    await flush();
    if (result instanceof http.RawResponse) return new Response(result.text as BodyInit, { headers: { "content-type": result.contentType, ...result.headers } });
    return json(200, result);
  } catch (err) {
    await flush();
    const { status, body } = http.errorPayload(err);
    return json(status, body);
  }
};

// Přehrávače v dashboardu: soubor z paměťového FS → blob URL (obnoví se, když se soubor změní).
const MIME: Record<string, string> = { wav: "audio/wav", mp3: "audio/mpeg", mp4: "video/mp4", png: "image/png", json: "application/json", srt: "text/plain", vtt: "text/vtt", md: "text/markdown; charset=utf-8", txt: "text/plain; charset=utf-8" };
const blobs = new Map<string, { version: number; url: string }>();
window.HCO_DEMO = {
  outputDir: OUTPUT,
  mediaUrl(rel: string) {
    const file = `${OUTPUT}/${rel}`;
    const entry = peek(file);
    if (!entry) return "";
    const cached = blobs.get(file);
    if (cached?.version === entry.version) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const type = MIME[rel.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";
    const url = URL.createObjectURL(new Blob([entry.data as BlobPart], { type }));
    blobs.set(file, { version: entry.version, url });
    return url;
  },
};
