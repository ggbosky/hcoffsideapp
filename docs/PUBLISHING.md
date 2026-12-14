# Publikace na YouTube – co doplnit pro ostrý provoz

Výchozí režim je **`DRY_RUN=true`**. Pipeline v něm připraví kompletní publikační balíček
(`output/episodes/ep-XXX/publish/`) a do `publication/dry-run-receipt.json` zapíše, co by se poslalo na YouTube.
**Nic se nenahrává.** Tento návod popisuje, co je potřeba pro skutečné nahrávání přes `YouTubePublisher`.

## Bezpečnostní pojistky v kódu

- Živá publikace běží jen s `DRY_RUN=false`. Bez toho nic nenahraje ani tlačítko v dashboardu, ani `publish`, ani CI.
- Publikovat jde jen **schválený** díl (`npm run cli -- approve ep-XXX`). Schválení platí pro konkrétní otisk balíčku:
  nové audio nebo video znamená nový balíček a nové schválení.
- Kontrola kvality nesmí mít chybu ani blokující nález. Tichý mock zvuk publikaci zablokuje, takže je potřeba ElevenLabs.
- Video se nahrává jako **`private`** (`config/publish.json` → `youtube.privacyStatus`). YouTube bez explicitního
  `privacyStatus` zveřejňuje jako `public`, proto ho kód posílá vždy.
- `containsSyntheticMedia: true` označuje obsah vytvořený pomocí AI (scénář, hlasy, obraz). Hodnotu nech zapnutou.
- Stejný díl se nenahraje dvakrát. Stav nahrávání je v `publication/youtube-upload.json` a přerušené nahrávání
  pokračuje tam, kde skončilo. Nové nahrání už zveřejněného dílu kód odmítne.

## 1. Google Cloud projekt a YouTube Data API

1. Otevři [Google Cloud Console](https://console.cloud.google.com/) a vytvoř projekt, např. `hc-offside`.
2. V **APIs & Services → Library** zapni **YouTube Data API v3**.
3. V **APIs & Services → OAuth consent screen** zvol typ *External* (nebo *Internal* v rámci Google Workspace),
   vyplň název aplikace a kontaktní e-mail a přidej scopes:
   - `https://www.googleapis.com/auth/youtube.upload` – nahrání videa a náhledového obrázku,
   - `https://www.googleapis.com/auth/youtube.force-ssl` – titulky (`captions.insert`) a přidání do playlistu.
     Samotný `youtube.upload` na titulky nestačí.
4. Dokud je aplikace ve stavu *Testing*, přidej do **Test users** účet, který spravuje kanál seriálu.

## 2. OAuth klient a refresh token

1. V **APIs & Services → Credentials → Create credentials → OAuth client ID** zvol typ **Desktop app**.
2. Do `.env` vlož:
   ```
   YOUTUBE_CLIENT_ID=…apps.googleusercontent.com
   YOUTUBE_CLIENT_SECRET=…
   ```
3. Spusť:
   ```bash
   npm run youtube:auth
   ```
   Skript otevře lokální adresu `http://127.0.0.1:<port>`, vypíše přihlašovací odkaz (OAuth s PKCE,
   `access_type=offline`, `prompt=consent`) a po přihlášení vypíše `YOUTUBE_REFRESH_TOKEN=…`.
   Přihlas se účtem, který kanál vlastní nebo spravuje.
4. Token ulož do `.env`, nebo jako GitHub secret (viz níže). **Nikdy ho necommituj.**

Když Google při obnově vrátí `invalid_grant`, je refresh token neplatný, odvolaný nebo vypršel.
`YouTubePublisher` to v chybě vypíše; stačí znovu spustit `npm run youtube:auth`.
U aplikací ve stavu *Testing* může Google platnost refresh tokenů omezit. Pro dlouhodobý provoz proto aplikaci
zveřejni (*Publish app*) a podle požadavků Google ji případně nech ověřit.

## 3. Ověření bez nahrávání

```bash
DRY_RUN=false npm run cli -- pipeline
```

V hlavičce musí být `publisher youtube` bez varování „chybí …“. Dashboard ukazuje odznak 🔴 ŽIVĚ.

## 4. Kvóty a audit

- Každé volání API spotřebuje jednotky denní kvóty projektu. Nahrání videa (`videos.insert`) je podle dokumentace
  Google počítané zvlášť. Náhled (`thumbnails.set`) stojí 50 jednotek a titulky (`captions.insert`) 400.
  Aktuální hodnoty najdeš v Google Cloud Console → **YouTube Data API v3 → Quotas** a v
  [kalkulačce kvót](https://developers.google.com/youtube/v3/determine_quota_cost).
- Videa nahraná přes neověřený (neauditovaný) projekt může YouTube omezit, např. na soukromá.
  Pro veřejné zveřejňování přes API požádej o
  [audit API (YouTube API Services – Audit and Quota Extension)](https://support.google.com/youtube/contact/yt_api_form).
  Do té doby nahrávej jako `private` a díl zveřejni ručně v YouTube Studiu.
- Kanál musí být ověřený (telefonem), jinak YouTube nepřijme vlastní náhledový obrázek. Pipeline to nezastaví,
  zapíše jen varování.

## 5. Nastavení v `config/publish.json`

| Klíč | Výchozí | Popis |
|---|---|---|
| `pipeline.requireApproval` | `true` | Schvalování i v dry-run (naostro je povinné vždy) |
| `pipeline.maxAttempts` | `3` | Kolikrát automat (cron, CI) zkusí selhaný krok |
| `youtube.privacyStatus` | `private` | `private` / `unlisted` / `public` |
| `youtube.categoryId` | `"1"` | Kategorie videa (1 = Film & Animation) |
| `youtube.selfDeclaredMadeForKids` | `false` | Prohlášení „pro děti“ (COPPA) – rozhodni podle obsahu seriálu |
| `youtube.containsSyntheticMedia` | `true` | Označení obsahu vytvořeného s pomocí AI |
| `youtube.notifySubscribers` | `false` | Upozornit odběratele při nahrání |
| `youtube.uploadThumbnail`, `uploadCaptions` | `true` | Náhledový obrázek a titulky (SRT) |
| `youtube.chunkSizeMb` | `8` | Velikost bloku při nahrávání (zaokrouhlí se na násobek 256 KiB) |
| `youtube.playlistId` | `null` | Přidat každý díl do playlistu |
| `metadata.voteUrl` | `null` | Odkaz na hlasování v popisu. Bez něj popis vyzve fanoušky, ať hlasují v komentářích |

## 6. Provoz

**Lokálně / vlastní server**

```bash
DRY_RUN=false npm run run-pipeline      # zveřejní jen schválené díly
```

Plánovaný běh přes cron nebo systemd je v `deploy/cron.example`.

**GitHub Actions** (`.github/workflows/pipeline.yml`)

1. **Settings → Environments → New environment `production`**. Zapni *Required reviewers*,
   aby každé živé spuštění ještě jednou potvrdil člověk.
2. Do prostředí `production` přidej secrets `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET` a `YOUTUBE_REFRESH_TOKEN`.
   Volitelně do repozitáře `ANTHROPIC_API_KEY` a `ELEVENLABS_API_KEY`.
3. **Actions → Pipeline epizod → Run workflow**:
   - `episode` = `ep-002`,
   - `approve` = ✔ (schválí aktuální balíček; ten si předtím stáhni jako artefakt z dry-run běhu a zkontroluj),
   - `dry_run` = ✘.
4. Plánovaný běh (každých 6 h) je vždy dry-run. Data se mezi běhy přenášejí přes `actions/cache`
   (cache se maže po 7 dnech bez použití), takže pro trvalý provoz je lepší vlastní server.

## Co kód zatím nedělá

- Plánované zveřejnění (`status.publishAt`, funguje jen u `private` videí) a automatické nahrání klipů jako Shorts.
  Klipy (16:9 i svislé 9:16 s titulky a popiskem v `clip-NN.txt`) leží v `episodes/<id>/clips/` připravené
  k ručnímu nahrání na YouTube Shorts, Instagram Reels nebo TikTok.
- Lokalizace metadat do dalších jazyků.
- Automatické čtení hlasů z komentářů a anket přímo z API sítí. Souhrny se zatím přenášejí exportem,
  webhookem z vlastního webu nebo ručně (krok 6 – `cli ingest`, `cli ingest-manual`, formulář v dashboardu).
