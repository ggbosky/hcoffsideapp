/**
 * Jednorázové získání YOUTUBE_REFRESH_TOKEN (OAuth 2.0 pro desktopové aplikace, loopback + PKCE).
 *
 *   1. Google Cloud Console → projekt → zapnout „YouTube Data API v3“
 *   2. OAuth consent screen (External/Internal) + scopes youtube.upload a youtube.force-ssl
 *   3. Credentials → Create credentials → OAuth client ID → typ „Desktop app“
 *   4. YOUTUBE_CLIENT_ID a YOUTUBE_CLIENT_SECRET do .env
 *   5. npm run youtube:auth  → otevři vypsanou adresu, přihlas se účtem s kanálem, povol přístup
 *   6. vypsaný YOUTUBE_REFRESH_TOKEN ulož do .env (lokálně) nebo do GitHub Secrets (CI)
 *
 * Token je tajný – nikam ho nevkládej do repozitáře. Podrobně: docs/PUBLISHING.md.
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { YT_SCOPES, YT_TOKEN_URL } from "../src/publisher/youtube-resource";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

if (existsSync(".env")) process.loadEnvFile(".env");
const clientId = process.env.YOUTUBE_CLIENT_ID?.trim();
const clientSecret = process.env.YOUTUBE_CLIENT_SECRET?.trim();
if (!clientId || !clientSecret) {
  console.error("✖ Chybí YOUTUBE_CLIENT_ID a/nebo YOUTUBE_CLIENT_SECRET (.env). Postup: docs/PUBLISHING.md");
  process.exit(1);
}

const b64url = (buf: Buffer) => buf.toString("base64url");
const verifier = b64url(randomBytes(48));
const challenge = b64url(createHash("sha256").update(verifier).digest());
const state = b64url(randomBytes(16));

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  if (url.pathname !== "/") {
    res.writeHead(404).end();
    return;
  }
  const done = (status: number, text: string) => {
    res.writeHead(status, { "content-type": "text/plain; charset=utf-8" }).end(text);
    server.close();
  };
  if (url.searchParams.get("state") !== state) return done(400, "Neplatný parametr state – spusť npm run youtube:auth znovu.");
  const error = url.searchParams.get("error");
  if (error) {
    console.error(`✖ Přihlášení odmítnuto: ${error}`);
    process.exitCode = 1;
    return done(400, `Přihlášení odmítnuto: ${error}`);
  }
  const code = url.searchParams.get("code");
  if (!code) return done(400, "Chybí autorizační kód.");

  try {
    const tokenRes = await fetch(YT_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        code_verifier: verifier,
      }),
    });
    const body = (await tokenRes.json()) as { refresh_token?: string; scope?: string; error?: string; error_description?: string };
    if (!tokenRes.ok || !body.refresh_token) {
      console.error(`✖ Výměna kódu selhala: ${body.error ?? tokenRes.status} ${body.error_description ?? ""}`);
      if (tokenRes.ok) console.error("  Google nevrátil refresh token – odeber aplikaci přístup (myaccount.google.com/permissions) a zkus to znovu.");
      process.exitCode = 1;
      return done(500, "Výměna kódu selhala – podrobnosti v terminálu.");
    }
    const missing = YT_SCOPES.filter((s) => !(body.scope ?? "").split(" ").includes(s));
    console.log("\n✔ Hotovo. Ulož do .env (nebo jako GitHub secret YOUTUBE_REFRESH_TOKEN):\n");
    console.log(`YOUTUBE_REFRESH_TOKEN=${body.refresh_token}\n`);
    if (missing.length) console.log(`⚠ Neudělená oprávnění: ${missing.join(", ")} – bez youtube.force-ssl se nenahrají titulky.`);
    console.log("Ověření bez nahrávání: DRY_RUN=false npm run cli -- pipeline   (publisher youtube musí být „připraven“)");
    done(200, "Hotovo – refresh token je v terminálu. Okno můžeš zavřít.");
  } catch (err) {
    console.error("✖", (err as Error).message);
    process.exitCode = 1;
    done(500, "Chyba – podrobnosti v terminálu.");
  }
});

let redirectUri = "";
server.listen(0, "127.0.0.1", () => {
  const { port } = server.address() as AddressInfo;
  redirectUri = `http://127.0.0.1:${port}`;
  const auth = new URL(AUTH_URL);
  auth.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: YT_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  }).toString();
  console.log("Otevři v prohlížeči a přihlas se účtem, který spravuje kanál seriálu:\n");
  console.log(auth.toString());
  console.log(`\nČekám na přesměrování na ${redirectUri} …`);
});
