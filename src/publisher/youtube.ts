import { existsSync } from "node:fs";
import { mkdir, open, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { PublishConfig } from "./config";
import { publicationDir } from "./package";
import type { EpisodePublisher, PublisherCheck, PublishInput, PublishOutcome } from "./types";
import { YT_API_BASE, YT_TOKEN_URL, YT_UPLOAD_BASE, youtubeInsertUrl, youtubeVideoResource } from "./youtube-resource";

/*
 * YouTube Data API v3 – živá publikace (DRY_RUN=false).
 *
 * CO DOPLNIT PRO PRODUKCI (podrobně docs/PUBLISHING.md):
 *  1. Google Cloud projekt se zapnutým „YouTube Data API v3“.
 *  2. OAuth klient typu „Desktop app“ → YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET.
 *  3. Refresh token pro účet kanálu: `npm run youtube:auth` → YOUTUBE_REFRESH_TOKEN
 *     (scopes youtube.upload + youtube.force-ssl – titulky bez force-ssl nejdou).
 *  4. Ověření kanálu (vlastní náhledové obrázky a odkazy v popisu ho vyžadují) a případně
 *     audit API projektu u Googlu, pokud má video jít rovnou veřejně.
 *  5. DRY_RUN=false. Výchozí privacyStatus je „private“ (config/publish.json) – zveřejnění pak ručně ve Studiu.
 *
 * Odolnost: resumable upload po blocích (násobky 256 KiB), opakování 500/502/503/504 a výpadků
 * spojení s exponenciálním čekáním, dotaz na stav nahrávání po přerušení. Stav (session URI, ID videa)
 * se ukládá do publication/youtube-upload.json PŘED nahráváním, takže opakovaný běh po pádu
 * pokračuje ve stejném nahrávání a nevytvoří duplicitní video.
 */

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface YouTubeCredentials {
  clientId: string | null;
  clientSecret: string | null;
  refreshToken: string | null;
}

interface UploadState {
  packageFingerprint: string;
  sessionUri: string | null;
  sessionCreatedAt: string | null;
  videoId: string | null;
  uploadedAt: string | null;
  thumbnail: "done" | "failed" | null;
  captions: "done" | "failed" | null;
  playlist: "done" | "failed" | null;
  notes: string[];
}

export class YouTubeError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly retryable = false,
  ) {
    super(message);
    this.name = "YouTubeError";
  }
}

const RETRYABLE = new Set([500, 502, 503, 504]);
const SESSION_MAX_AGE_MS = 6 * 24 * 3_600_000; // session URI platí omezeně dlouho (cca týden)

export class YouTubePublisher implements EpisodePublisher {
  readonly name = "youtube";
  readonly dryRun = false;
  private readonly chunkSize: number;

  constructor(
    private readonly creds: YouTubeCredentials,
    private readonly settings: PublishConfig,
    private readonly fetchImpl: FetchLike = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    opts: { chunkSizeBytes?: number; maxRetries?: number } = {},
  ) {
    // Blok musí být násobek 256 KiB (poslední blok může být kratší).
    const unit = 256 * 1024;
    this.chunkSize = opts.chunkSizeBytes ?? Math.max(1, Math.round((settings.youtube.chunkSizeMb * 1024 * 1024) / unit)) * unit;
    this.maxRetries = opts.maxRetries ?? 6;
  }
  private readonly maxRetries: number;

  async check(): Promise<PublisherCheck> {
    const missing = [
      !this.creds.clientId && "YOUTUBE_CLIENT_ID",
      !this.creds.clientSecret && "YOUTUBE_CLIENT_SECRET",
      !this.creds.refreshToken && "YOUTUBE_REFRESH_TOKEN (npm run youtube:auth)",
    ].filter((x): x is string => Boolean(x));
    return missing.length
      ? { ok: false, detail: `YouTube: chybí ${missing.join(", ")} – viz docs/PUBLISHING.md.`, missing }
      : { ok: true, detail: `YouTube Data API v3 (${this.settings.youtube.privacyStatus}, kategorie ${this.settings.youtube.categoryId})`, missing };
  }

  async publish({ pkg, outputRoot, now }: PublishInput): Promise<PublishOutcome> {
    const status = await this.check();
    if (!status.ok) throw new YouTubeError(status.detail);
    if (!pkg.files.video) throw new YouTubeError("Balíček nemá video.");
    const videoFile = path.join(outputRoot, pkg.files.video);
    if (!existsSync(videoFile)) throw new YouTubeError(`Video ${pkg.files.video} neexistuje.`);

    const dir = publicationDir(outputRoot, pkg.episodeId);
    await mkdir(dir, { recursive: true });
    const stateFile = path.join(dir, "youtube-upload.json");
    let state = await readState(stateFile);
    if (!state || state.packageFingerprint !== pkg.fingerprint) {
      if (state?.videoId) {
        throw new YouTubeError(
          `Díl už je na YouTube (video ${state.videoId}) z jiné verze balíčku. Nové nahrání by vytvořilo duplicitní video – smaž ${path.relative(outputRoot, stateFile)} jen pokud to opravdu chceš.`,
        );
      }
      state = { packageFingerprint: pkg.fingerprint, sessionUri: null, sessionCreatedAt: null, videoId: null, uploadedAt: null, thumbnail: null, captions: null, playlist: null, notes: [] };
    }
    const save = () => writeFile(stateFile, `${JSON.stringify(state, null, 2)}\n`);
    const token = await this.accessToken();
    const warnings: string[] = [];

    // 1) Video (resumable upload, pokračuje v přerušeném nahrávání)
    if (!state.videoId) {
      const { size } = await stat(videoFile);
      for (let attempt = 0; !state.videoId && attempt < 2; attempt++) {
        const fresh = !state.sessionUri || !state.sessionCreatedAt || Date.now() - Date.parse(state.sessionCreatedAt) > SESSION_MAX_AGE_MS;
        if (fresh) {
          state.sessionUri = await this.startSession(token, pkg, size);
          state.sessionCreatedAt = now;
          await save();
        }
        try {
          const video = await this.uploadFile(state.sessionUri!, videoFile, size, token);
          state.videoId = video.id;
          state.uploadedAt = new Date().toISOString();
          state.sessionUri = null;
          await save();
        } catch (err) {
          if (err instanceof YouTubeError && err.status === 404) {
            // Session vypršela → nové nahrávání (jednou).
            state.sessionUri = null;
            await save();
            continue;
          }
          throw err;
        }
      }
      if (!state.videoId) throw new YouTubeError("Nahrávání se nepodařilo dokončit (session opakovaně vypršela).");
    }
    const videoId = state.videoId;

    const st: UploadState = state;
    // 2) Doplňky – chyba nezastaví publikaci (video už je nahrané), jen se zaznamená.
    const extra = async (key: "thumbnail" | "captions" | "playlist", enabled: boolean, run: () => Promise<void>) => {
      if (!enabled || st[key] === "done") return;
      try {
        await run();
        st[key] = "done";
      } catch (err) {
        st[key] = "failed";
        warnings.push(`YouTube ${key}: ${(err as Error).message}`);
      }
      await save();
    };
    await extra("thumbnail", this.settings.youtube.uploadThumbnail && Boolean(pkg.files.thumbnail), async () => {
      const png = await readFile(path.join(outputRoot, pkg.files.thumbnail!));
      await this.call(`${YT_UPLOAD_BASE}/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "image/png" }, body: new Uint8Array(png) });
    });
    await extra("captions", this.settings.youtube.uploadCaptions && Boolean(pkg.files.subtitles), async () => {
      const srt = await readFile(path.join(outputRoot, pkg.files.subtitles!));
      const boundary = `hco-${Math.random().toString(36).slice(2)}`;
      const meta = JSON.stringify({ snippet: { videoId, language: pkg.metadata.language, name: "Čeština", isDraft: false } });
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
        srt,
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      await this.call(`${YT_UPLOAD_BASE}/captions?uploadType=multipart&part=snippet`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": `multipart/related; boundary=${boundary}` },
        body: new Uint8Array(body),
      });
    });
    await extra("playlist", Boolean(this.settings.youtube.playlistId), async () => {
      await this.call(`${YT_API_BASE}/playlistItems?part=snippet`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json; charset=UTF-8" },
        body: JSON.stringify({ snippet: { playlistId: this.settings.youtube.playlistId, resourceId: { kind: "youtube#video", videoId } } }),
      });
    });

    state.notes = warnings;
    await save();
    return {
      url: `https://www.youtube.com/watch?v=${videoId}`,
      externalId: videoId,
      receiptPath: path.relative(outputRoot, stateFile).split(path.sep).join("/"),
      note: `Nahráno na YouTube jako ${this.settings.youtube.privacyStatus} (video ${videoId}).`,
      warnings,
    };
  }

  /** OAuth: refresh token → access token. */
  async accessToken(): Promise<string> {
    const res = await this.fetchImpl(YT_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.creds.clientId ?? "",
        client_secret: this.creds.clientSecret ?? "",
        refresh_token: this.creds.refreshToken ?? "",
        grant_type: "refresh_token",
      }).toString(),
    });
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string; error_description?: string };
    if (!res.ok || !json.access_token) {
      const hint = json.error === "invalid_grant" ? " Refresh token je neplatný, odvolaný nebo vypršel – vygeneruj nový (npm run youtube:auth)." : "";
      throw new YouTubeError(`OAuth token se nepodařilo obnovit (${res.status} ${json.error ?? ""}).${hint}`, res.status);
    }
    return json.access_token;
  }

  private async startSession(token: string, pkg: PublishInput["pkg"], size: number): Promise<string> {
    const res = await this.withRetry(() =>
      this.fetchImpl(youtubeInsertUrl(this.settings.youtube), {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-length": String(size),
          "x-upload-content-type": "video/mp4",
        },
        body: JSON.stringify(youtubeVideoResource(pkg, this.settings.youtube)),
      }),
    );
    if (!res.ok) throw await apiError(res, "videos.insert");
    const location = res.headers.get("location");
    if (!location) throw new YouTubeError("YouTube nevrátil adresu pro nahrávání (hlavička Location).");
    return location;
  }

  /** Nahraje soubor po blocích; po chybě zjistí, kolik bajtů server má, a pokračuje. */
  private async uploadFile(session: string, file: string, size: number, token: string): Promise<{ id: string }> {
    const fh = await open(file, "r");
    try {
      let offset = await this.uploadedBytes(session, size, token);
      if (typeof offset !== "number") return offset; // už dokončeno
      let failures = 0;
      while (true) {
        const end = Math.min(offset + this.chunkSize, size) - 1;
        const chunk = Buffer.alloc(end - offset + 1);
        await fh.read(chunk, 0, chunk.length, offset);
        let res: Response | null = null;
        try {
          res = await this.fetchImpl(session, {
            method: "PUT",
            headers: { authorization: `Bearer ${token}`, "content-length": String(chunk.length), "content-range": `bytes ${offset}-${end}/${size}` },
            body: new Uint8Array(chunk),
          });
        } catch {
          res = null; // výpadek spojení → zjistit stav a pokračovat
        }
        if (res && (res.status === 200 || res.status === 201)) return parseVideo(res);
        if (res && res.status === 308) {
          offset = nextOffset(res);
          failures = 0;
          continue;
        }
        if (res && !RETRYABLE.has(res.status)) throw await apiError(res, "nahrávání videa");
        if (++failures > this.maxRetries) throw new YouTubeError(`Nahrávání selhalo ani po ${this.maxRetries} pokusech.`, res?.status ?? null, true);
        await this.sleep(backoff(failures, res));
        const resumed = await this.uploadedBytes(session, size, token);
        if (typeof resumed !== "number") return resumed;
        offset = resumed;
      }
    } finally {
      await fh.close();
    }
  }

  /** Dotaz na stav nahrávání: kolik bajtů server přijal (nebo hotové video). */
  private async uploadedBytes(session: string, size: number, token: string): Promise<number | { id: string }> {
    const res = await this.withRetry(() =>
      this.fetchImpl(session, { method: "PUT", headers: { authorization: `Bearer ${token}`, "content-length": "0", "content-range": `bytes */${size}` } }),
    );
    if (res.status === 200 || res.status === 201) return parseVideo(res);
    if (res.status === 308) return nextOffset(res);
    throw await apiError(res, "stav nahrávání");
  }

  private async withRetry(run: () => Promise<Response>): Promise<Response> {
    for (let i = 0; ; i++) {
      let res: Response | null = null;
      try {
        res = await run();
      } catch (err) {
        if (i >= this.maxRetries) throw new YouTubeError(`Spojení s YouTube selhalo: ${(err as Error).message}`, null, true);
      }
      if (res && (!RETRYABLE.has(res.status) || i >= this.maxRetries)) return res;
      await this.sleep(backoff(i + 1, res));
    }
  }

  private async call(url: string, init: RequestInit): Promise<unknown> {
    const res = await this.withRetry(() => this.fetchImpl(url, init));
    if (!res.ok) throw await apiError(res, url.replace(/\?.*$/, ""));
    return res.json().catch(() => null);
  }
}

function nextOffset(res: Response): number {
  const m = /bytes=0-(\d+)/.exec(res.headers.get("range") ?? "");
  return m ? Number(m[1]) + 1 : 0;
}

async function parseVideo(res: Response): Promise<{ id: string }> {
  const json = (await res.json().catch(() => null)) as { id?: string } | null;
  if (!json?.id) throw new YouTubeError("YouTube nevrátil ID videa.");
  return { id: json.id };
}

function backoff(attempt: number, res: Response | null): number {
  const after = Number(res?.headers.get("retry-after"));
  if (Number.isFinite(after) && after > 0) return after * 1000;
  return Math.min(60_000, 1000 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 500);
}

async function apiError(res: Response, what: string): Promise<YouTubeError> {
  const text = await res.text().catch(() => "");
  let reason = text.slice(0, 300);
  try {
    const j = JSON.parse(text) as { error?: { message?: string; errors?: { reason?: string }[] } };
    reason = `${j.error?.errors?.[0]?.reason ?? ""} ${j.error?.message ?? ""}`.trim() || reason;
  } catch {
    // není JSON
  }
  const hint = res.status === 401 ? " (neplatný přístupový token)" : res.status === 403 ? " (chybí oprávnění nebo došla kvóta)" : "";
  return new YouTubeError(`YouTube ${what}: ${res.status}${hint} ${reason}`.trim(), res.status, RETRYABLE.has(res.status));
}

async function readState(file: string): Promise<UploadState | null> {
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(await readFile(file, "utf8")) as UploadState;
  } catch {
    return null;
  }
}
