# HC Offside – interaktivní animovaný seriál s hlasováním komunity

MVP jádro pro seriál, jehož děj řídí fanoušci. Obsahuje **stav světa a klubové kasy**, **postavy**,
**hlasování a bodovou ekonomiku** (hlasy, lajky, komentáře, sdílení, sledující plní kasu; volby mají cenu
a nouzové řešení), **automatické uzavírání kol**, **zvukové studio** (TTS přes ElevenLabs nebo offline mock,
změřená stopáž, časová osa a audio manifest pro render), **vizuální vrstvu a automatickou střižnu**
(knihovna pozadí a postav s výrazy, zástupné obrázky, volitelné generování přes OpenAI Images, vizuální plán scén,
render MP4 přes FFmpeg s titulky, tabulemi a pohybem kamery), **generátor strukturovaného scénáře** (Claude API + offline šablona) a jednoduchý
**webový dashboard** i **CLI**. **Automatizace a publikace** (krok 5): stav běhu každého dílu s bezpečným
opakováním selhaného kroku, `run-pipeline` pro cron / GitHub Actions, publikační balíček (název, popis se shrnutím
hlasování a kasy, kapitoly z časové osy, tagy, klipy, náhledový obrázek, kontrola kvality), schvalování
a adaptéry publikace – výchozí **`DryRunPublisher`** (nic nenahraje) a připravený **`YouTubePublisher`**.

```
hlasy + interakce ──► closeVotingRound: vítěz → kasa stačí? ──► splněno / nouzové řešení ──► scénář dílu
        ▲                                                                   │
        └──────────── nové hlasování (cliffhanger z konce dílu) ◄──────────┘
                                                                            │
         zvukové studio: repliky → WAV → stopáž → časová osa ─► vizuální plán ─► střižna (FFmpeg) → episode.mp4
                                                                            │
         publikační balíček (metadata, kapitoly, klipy, kvalita) ─► ⏸ schválení ─► publikace (dry-run / YouTube)
```

> Ukázková data popisují fiktivní amatérský hokejový klub „HC Offside“. Celý svět (postavy, lokace,
> milníky, první hlasování) je v `data/seed/*.json` – přepiš ho a máš jiný seriál.

## Živá ukázka

**https://ggbosky.github.io/hcoffsideapp/** – dashboard i celá aplikace běží přímo v prohlížeči (bez serveru):
hlasování, kasa, uzavření kola, generování dílu, zvukové studio i vizuální plán dílu. Data se ukládají jen v tvém prohlížeči (IndexedDB).
Ukázka používá offline šablonový generátor, tiché mock audio a dry-run publikaci; Claude, ElevenLabs a render videa (FFmpeg) běží v lokální aplikaci
(pipeline proto v ukázce skončí u kroku Video s vysvětlením, náhled metadat, kapitol a klipů ale funguje).

Po změně kódu ukázku přegeneruj a commitni (CI hlídá, že je aktuální):

```bash
npm run build:pages   # → index.html, site/, .nojekyll
```

## Rychlý start

Požadavky: **Node.js 22+**. FFmpeg pro render videa se stáhne automaticky s `npm install`
(volitelný balíček `ffmpeg-static`); jinak ho stačí mít v `PATH` nebo nastavit `FFMPEG_PATH`.

```bash
npm install
cp .env.example .env      # volitelné – bez klíče běží offline šablonový generátor
npm run dev               # dashboard na http://localhost:3000
```

Nebo vše z terminálu:

```bash
npm run cli -- status              # stav světa, kasa, milníky, aktivní hlasování
npm run cli -- vote pepa B 2       # hlas pro B posílený 2 body (váha 3)
npm run cli -- interact pepa share # interakce: like | comment [text] | share | follow
npm run cli -- simulate 20         # 20 náhodných hlasů fiktivních fanoušků
npm run cli -- close               # uzavře kolo, napíše díl, otevře nové hlasování (alias: generate)
npm run cli -- tick                # uzavře kolo jen tehdy, když mu vypršel čas (pro cron)
npm run cli -- audio               # namluví poslední díl, změří stopáž a zapíše časovou osu
npm run cli -- plan                # vizuální plán posledního dílu (segmenty, kdo mluví, kamera, tabule)
npm run cli -- video --preview     # rychlý náhled: prvních 15 s v 960×540
npm run cli -- video               # vizuály + render celého dílu → output/episodes/ep-XXX/episode.mp4
npm run cli -- show                # vypíše poslední scénář jako Markdown
npm run cli -- pipeline            # stav pipeline: fáze dílů, kroky, chyby, schválení, publikace
npm run run-pipeline               # posune díly co nejdál bez člověka (zastaví se u schválení)
npm run cli -- package             # publikační balíček posledního dílu (metadata, kapitoly, klipy, kvalita)
npm run cli -- approve ep-002      # schválí balíček k publikaci
npm run cli -- publish ep-002      # publikace – výchozí DRY_RUN=true: jen účtenka, nic se nenahraje
npm run cli -- retry               # zopakuje selhaný krok (hotové části zůstanou)
npm run cli -- reset               # vrátí data do výchozího stavu ze seed souborů
```

Ukázku výstupu najdeš v [`data/examples/ep-002.example.md`](data/examples/ep-002.example.md)
(a jako JSON v `ep-002.example.json`), ukázku publikačního balíčku v
[`ep-002.publish-review.example.md`](data/examples/ep-002.publish-review.example.md),
`ep-002.publish-package.example.json` a `ep-002.thumbnail.example.png`.

### Zapojení Claude API

Do `.env` doplň `ANTHROPIC_API_KEY` (klíč z [Claude Console](https://platform.claude.com/)).
S `SCRIPT_GENERATOR=auto` (výchozí) se pak scénáře píšou přes Claude, bez klíče přes šablonu.

| Proměnná | Výchozí | Popis |
|---|---|---|
| `ANTHROPIC_API_KEY` | – | Klíč ke Claude API |
| `CLAUDE_MODEL` | `claude-opus-5-5` | Model pro psaní scénářů |
| `CLAUDE_EFFORT` | `medium` | `low` / `medium` / `high` / `xhigh` / `max` – hloubka přemýšlení vs. cena |
| `CLAUDE_MAX_TOKENS` | `32000` | Strop délky odpovědi (odpověď se streamuje) |
| `SCRIPT_GENERATOR` | `auto` | `auto` / `claude` / `template` |
| `SCRIPT_FALLBACK_ON_ERROR` | `true` | Když Claude selže, díl napíše šablona (poznamená to do `generatedBy.note`) |

Generátor používá **structured outputs** (Zod schéma → odpověď je vždy validní JSON, ID postav a lokací
jsou enumy), **streaming** a **server-side fallback** (při odmítnutí požadavku API zkusí záložní model).
Pokud se k API přihlašuješ jinak než proměnnou prostředí (např. přes `ant auth login`), nastav
`SCRIPT_GENERATOR=claude`.

Ostatní proměnné (port, cesty k datům, poskytovatelé) jsou popsané v [`.env.example`](.env.example).
Bodová ekonomika se nastavuje v **jednom souboru** [`config/economy.json`](config/economy.json)
(jiný soubor: `ECONOMY_CONFIG`), automatické uzavírání kol `AUTO_CLOSE_CHECK_SEC` (výchozí 60 s, `0` = vypnuto).

### Zvukové studio (krok 3)

`npm run cli -- audio [ep-XXX]` nebo tlačítko **„🎙 Vygenerovat audio pro epizodu“** v přehledu dílu:

1. projde scény → záběry → repliky v pořadí scénáře, každou repliku namluví hlasem postavy
   (Voice Registry: `voice` v `data/seed/characters.json`, vypravěč v `world.json › series.narrator`),
2. každý uložený klip **změří** (WAV přesně z hlavičky; jiné formáty přes `ffprobe`),
3. postaví časovou osu: úvod vypravěče → záběry (lead-in, repliky, pauza `0.3 s` mezi replikami, tail) → výzva k hlasování,
4. do scénáře zapíše `startTimeSeconds` / `durationSeconds` / `audioFilePath` u scén, `startTimeSeconds` /
   `endTimeSeconds` u záběrů a časy u replik; do `episode.audio` celkovou stopáž vs. cíl (`targetEpisodeLengthSec` = 480 s),
5. uloží dialogové stopy scén, celou dialogovou stopu a **`audio-manifest.json`** se značkami pro SFX
   a hudební podkres (`ducking: true` + úseky řeči, kdy se hudba ztlumí).

```
data/runtime/output/episodes/ep-002/
├── audio/lines/s01-sh02-l01-trener-bohous.wav   # klip každé repliky
├── audio/narration/intro.wav, outro.wav         # vypravěč
├── audio/scene-001.wav …                        # dialogová stopa scény (přesně na délku scény)
├── audio/episode-dialogue.wav                   # celý díl
└── audio-manifest.json                          # časová osa pro render (ukázka: data/examples/)
```

| Proměnná | Výchozí | Popis |
|---|---|---|
| `TTS_PROVIDER` | `auto` | `auto` (ElevenLabs, je-li klíč) / `elevenlabs` / `mock` (tiché klipy, odhad délky podle znaků – zdarma, offline) |
| `ELEVENLABS_API_KEY` | – | Klíč k ElevenLabs |
| `AUDIO_CONFIG` | `./config/audio.json` | Pauzy, vypravěč, hudba/SFX, model (`eleven_multilingual_v2`) a formát (`wav_24000`), souběh, cache |

- **Žádné další balíčky** nejsou potřeba: studio pracuje s WAV (PCM 16 bit), délku čte z hlavičky a stopy
  skládá s přesností na vzorek. FFmpeg (`ffprobe`) je volitelný – jen pro měření jiných formátů než WAV.
- Klipy se ukládají do cache (`output/.tts-cache/`, klíč = text + hlas + model) – přegenerování
  dílu po úpravě jedné repliky zaplatí jen tu repliku.
- `voiceId` v seed datech jsou **ukázková ID výchozích hlasů ElevenLabs** – ověř je ve svém účtu
  (Voices → ID) a nahraď hlasy, které ti sednou. Chybějící `voiceId` se ohlásí dřív, než se cokoli zaplatí.
- Namlouvání běží mimo zámek aplikace, takže hlasování mezitím funguje dál.

### Vizuální vrstva a střižna (krok 4)

`npm run cli -- video [ep-XXX] [--preview] [--seconds N] [--from S]` nebo v přehledu dílu tlačítka
**„⚡ Rychlý náhled (15 s)“** a **„🎬 Vygenerovat vizuály a vyrenderovat video“** (chybí-li audio, nejdřív se vygeneruje):

1. **Vizuální plán** (`buildEpisodeVisualPlan` → `buildSceneVisualPlan` pro každou scénu, čisté funkce): segmenty
   úvod → scény → výzva přesně podle `startTimeSeconds`/`durationSeconds` z kroku 3. Pro každou scénu:
   pozadí lokace (tónované podle denní doby), postavy vlevo/uprostřed/vpravo podle typu záběru
   (celek, polocelek, detail, přes rameno), **mluvčí zvýrazněný** (výraz „talking“, větší, ostatní ztlumení
   a s výrazem podle emoce), tabule (rozhodnutí z hlasování, stav kasy, milník, hlasovací volby s cenou),
   pohyb kamery (nájezd, odjezd, švenk – plynule po celou dobu scény) a titulky po replikách.
2. **Obrázky** (`VisualAssetProvider`): `LocalAssetProvider` bere pozadí a postavy z knihovny `assets/`
   ([popis struktury](assets/README.md)); co chybí, nahradí **čistým zástupným PNG** (název lokace / postava
   s výrazem a jmenovkou), takže render nikdy nespadne. S `OPENAI_API_KEY` (`IMAGE_PROVIDER=auto|openai`)
   `ExternalImageProvider` chybějící obrázky vygeneruje přes OpenAI Images a **uloží do knihovny** – další
   výrazy postavy vznikají úpravou jejího neutrálního obrázku (stejný vzhled), limit `maxImagesPerRun` hlídá útratu.
3. **Skládání vrstev** (SVG → PNG přes `@resvg/resvg-js` s fontem DejaVu kvůli diakritice): vrstva scény
   (pozadí + postavy) a průhledná vrstva rozhraní (titulky, tabule, popisek lokace) – jen při změně stavu, ne pro každý snímek.
4. **Render** (`FFmpegRenderer`): každý segment s přesným počtem snímků (globální mřížka `round(t × fps)`),
   pohyb kamery (`zoompan`), překrytí rozhraním a prolínačka; segmenty běží souběžně a spojí se bez překódování.
   Pak se přimíchá dialogová stopa, hudba a efekty z `audio-manifest.json` (ztlumení hudby pod řečí) a titulky
   jako vypínatelná stopa. Výsledek se ověří čtením MP4 (délka, stopy).

```
data/runtime/output/episodes/ep-002/
├── visual-plan.json             # vizuální plán (segmenty, stavy, titulky, tabule, kamera; ukázka: data/examples/)
├── subtitles.srt, subtitles.vtt # titulky celého dílu
├── visual/storyboard/*.png      # náhled každého záběru (dashboard, přeskakování ve videu)
├── preview.mp4                  # rychlý náhled (nižší rozlišení, prvních N s)
└── episode.mp4                  # finální díl 1920×1080 @ 25 fps, H.264 + AAC + titulky
```

| Proměnná | Výchozí | Popis |
|---|---|---|
| `VISUAL_CONFIG` | `./config/visual.json` | Rozlišení, fps, kvalita, náhled, kamera, prolínačky, velikosti postav, titulky, tabule, OpenAI model a styl |
| `VISUAL_ASSETS_DIR` | `./assets` | Knihovna obrázků pozadí a postav |
| `IMAGE_PROVIDER` | `auto` | `auto` (OpenAI, je-li klíč) / `openai` / `local` (jen knihovna + zástupné obrázky) |
| `OPENAI_API_KEY` | – | Klíč k OpenAI Images (model `gpt-image-2`, nastavitelný v `config/visual.json`) |
| `FFMPEG_PATH` | – | Cesta k `ffmpeg`; prázdné = `ffmpeg-static`, pak `ffmpeg` z `PATH` |
| `FFMPEG_JOBS` | ½ jader (max. 4) | Kolik segmentů renderovat souběžně |

- **Systémové závislosti:** jen FFmpeg – instaluje se sám přes `ffmpeg-static` (Windows/macOS/Linux, x64 i ARM).
  Když stažení selže (offline, firemní proxy): `winget install ffmpeg` / `brew install ffmpeg` / `sudo apt install ffmpeg`.
  Python ani prohlížeč nejsou potřeba.
- **Rychlost:** 82s díl v 1080p se na 4jádrovém stroji vyrenderuje zhruba za minutu, náhled za ~3 s.
- **Konzistence postav:** jedna postava = jedna složka `assets/characters/<id>/` s výrazy; cesty lze přepsat
  v `characters[].visual.expressions` a `world.locations[].visual` (pozadí, varianty podle denní doby, paleta).
- **Úprava díla:** při novém namluvení se video zneplatní (časování se mohlo změnit) – stačí znovu „Vygenerovat video“.

### Automatizace a publikace (krok 5)

Každý díl má **běh pipeline** (`data/runtime/pipeline-runs.json`) s fázemi

```
draft → voting_closed → script_ready → audio_ready → video_ready → awaiting_approval → approved → published
                                     (kdykoli)  failed  – s krokem, důvodem, kódem chyby a číslem pokusu
```

Fáze se **odvozuje ze skutečného stavu** (díl existuje, audio a video jsou na disku, video je novější než audio,
balíček odpovídá aktuálnímu dílu, schválení platí pro tento balíček…), takže sedí i po ručních zásazích.
Do běhu se zapisují pokusy, chyby, schválení, publikace a historie událostí (kdo/co spustil: cli, ui, cron, ci).

**`npm run run-pipeline`** (= `cli run-pipeline`) posune díly tak daleko, jak to jde bez člověka:
uzavře prošlé kolo → audio → video → balíček → **⏸ čeká na schválení** → publikace.

- **Idempotence:** hotové kroky se přeskočí – opakovaný běh nic nepřegeneruje. Nové audio zneplatní video,
  nové video zneplatní balíček i schválení (otisk balíčku).
- **Retry jen selhaného kroku:** po chybě zůstanou hotové části; další běh pokračuje od selhaného kroku.
  Automatické běhy (cron, CI, plánovač) to zkusí nejvýš `pipeline.maxAttempts`× (výchozí 3), pak čekají na
  `npm run cli -- retry`. Plné přegenerování jen na vyžádání: `--force audio,video,package` nebo `--full`.
- **Další volby:** `[ep-XXX]` jen jeden díl · `--until video_ready` zastavit ve fázi · `--close-now` uzavřít kolo hned ·
  `--no-close` neuzavírat · `--retry` ignorovat limit pokusů · `--dry-run` vynutit dry-run.
  Výsledek: přehled kroků, exit kód 1 při chybě, v GitHub Actions shrnutí v záložce Summary.
- **Zámek:** souběžné běhy (cron, CI, server, ruční) hlídá `data/runtime/.pipeline.lock`; opuštěný zámek se převezme.

**Publikační balíček** (`npm run cli -- package`, tlačítko „📦 Připravit balíček“) – nic se nenahrává:

```
data/runtime/output/episodes/ep-002/publish/
├── package.json          # vše strojově (metadata, kapitoly, klipy, kvalita, otisk)
├── title.txt, description.txt, tags.txt, chapters.txt
├── social.md             # krátký post (≤ 280), Instagram/TikTok/Shorts, komunita
├── quality-report.md     # kontrola videa a audia
├── review.md             # vše na jednom místě ke schválení
├── thumbnail.png         # náhledový obrázek 1280×720 (snímek z videa + název + „DÍL N“)
└── clips/clip-01.mp4 …   # krátké ukázky (nejzajímavější úseky)
```

- **Název** ze šablony (`{title} | {series} – díl {n}`) + varianty, **popis** s loglinem, shrnutím hlasování
  (procenta, splněno/nouzově), stavem kasy, milníky, kapitolami a výzvou k dalšímu hlasování; limity YouTube
  (název ≤ 100, popis ≤ 5000 znaků, tagy ≤ 500 znaků, bez `<` `>`).
- **Kapitoly** z časové osy scén: úvod, dějové bloky podle změn lokace (sousední scény na stejném místě se sloučí),
  hlasovací výzva; první `0:00`, každá ≥ 10 s (pravidla YouTube).
- **Klipy:** okna souvislých záběrů v rámci scény skórovaná podle emocí, humoru, peněz/rozhodnutí, hlášek postav
  a detailů; nepřekrývají se, délka `clips.minSec`–`maxSec` (`startTimeSeconds`, `durationSeconds`).
- **Kontrola kvality:** MP4 čitelné, stopy obrazu a zvuku, délka videa = zvuková osa, rozlišení, skutečné hlasy
  (mock audio **blokuje živou publikaci**), hlasitost (špičky, RMS), titulky, zástupné obrázky, QA scénáře.

**Schválení a publikace** – adaptér `EpisodePublisher` (`src/publisher/types.ts`):

| | `DryRunPublisher` (výchozí, `DRY_RUN=true`) | `YouTubePublisher` (`DRY_RUN=false`) |
|---|---|---|
| Co dělá | zapíše `publication/dry-run-receipt.json`: co by se odeslalo (požadavky API, velikosti souborů) | YouTube Data API v3: resumable upload po blocích, náhled, titulky, playlist |
| Schválení | podle `pipeline.requireApproval` (výchozí ano) | **vždy** + kontrola kvality bez blokujících nálezů |
| Opakování | kdykoli | nikdy dvakrát stejný díl (stav nahrávání v `publication/youtube-upload.json`, přerušené nahrávání pokračuje) |

Video se nahrává jako **`private`** (nastavitelné v `config/publish.json`), s `containsSyntheticMedia: true`.
Co je potřeba pro ostré nahrávání (Google Cloud projekt, OAuth, `npm run youtube:auth`, audit API, kvóty):
**[`docs/PUBLISHING.md`](docs/PUBLISHING.md)**.

**Plánování:**

- **GitHub Actions** – [`.github/workflows/pipeline.yml`](.github/workflows/pipeline.yml): každých 6 h dry-run
  (uzavření prošlého kola → … → čeká na schválení), ručně s volbou dílu, schválení, `force` a `dry_run=false`
  (prostředí `production` se secrets). Balíčky ke kontrole jako artefakt.
- **cron / systemd** na vlastním serveru – [`deploy/cron.example`](deploy/cron.example).
- **plánovač serveru** – `PIPELINE_AUTORUN_SEC=900 npm start` (jinak server jen uzavírá kola po termínu).

| Proměnná | Výchozí | Popis |
|---|---|---|
| `DRY_RUN` | `true` | `true` = nic se nenahrává; `false` = živá publikace schválených dílů |
| `PUBLISHER` | `youtube` | Cíl živé publikace |
| `PUBLISH_CONFIG` | `./config/publish.json` | Schvalování, pokusy, šablony metadat, kapitoly, klipy, kvalita, YouTube |
| `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN` | – | OAuth pro YouTube (jen živý režim) |
| `PIPELINE_AUTORUN_SEC` | `0` | Plánovač serveru: run-pipeline každých N s |
| `PIPELINE_TRIGGER` | `cli` / `ci` | Kdo běh spustil (historie, limit automatických pokusů) |

V dashboardu: karta **„Pipeline a publikace“** (fáze všech dílů, ▶ Spustit pipeline, odznak DRY-RUN / ŽIVĚ)
a v detailu dílu panel **„📤 Publikace“** – kroky, náhled balíčku (název, tagy, kapitoly a klipy s přeskočením
ve videu, kontrola kvality, popis, texty pro sítě, náhledový obrázek) a tlačítka Připravit balíček / Schválit /
Zamítnout / Publikovat (dry-run) / Zopakovat krok.

## Struktura repozitáře

```
├── config/economy.json       # váhy interakcí, boost, konta, délka kola (JEDINÉ místo pro ekonomiku)
├── config/audio.json         # zvukové studio: pauzy, vypravěč, hudba/SFX, ElevenLabs model a formát
├── config/visual.json        # vizuály a střižna: rozlišení, fps, náhled, kamera, titulky, tabule, OpenAI Images
├── config/publish.json       # publikace: schvalování, pokusy, metadata, kapitoly, klipy, kvalita, YouTube
├── .github/workflows/        # ci.yml (testy, smoke testy) + pipeline.yml (plánovaný run-pipeline)
├── deploy/cron.example       # cron / systemd pro běh na vlastním serveru
├── assets/                   # knihovna obrázků pozadí a postav (chybějící → zástupné PNG)
├── data/
│   ├── seed/                 # výchozí svět: world, characters, rounds, voters (verzováno)
│   ├── examples/             # ukázkový vygenerovaný díl (JSON + Markdown)
│   └── runtime/              # běhová data – vytvoří se samo, je v .gitignore
├── schemas/                  # JSON Schema datových modelů (generuje `npm run schemas`)
├── public/                   # dashboard (HTML + CSS + čisté JS, bez buildu)
├── web/demo/                 # verze pro GitHub Pages: celá aplikace v prohlížeči (shimy node:*)
├── index.html, site/         # sestavená ukázka (npm run build:pages)
├── scripts/                  # export-schemas.ts, build-pages.ts, youtube-auth.ts (OAuth refresh token)
├── src/
│   ├── domain/               # Zod schémata a typy: world, character, voting, episode
│   ├── audio/                # zvukové studio: TTS adaptéry, měření, časová osa, manifest, WAV
│   ├── visual/               # vizuální plán, knihovna obrázků (lokální / OpenAI), SVG grafika, skládání vrstev
│   ├── renderer/             # střižna: rozhraní VideoRenderer, FFmpeg render, titulky, kontrola MP4
│   ├── economy/              # konfigurace, kasa (účetní kniha), interakce a jejich limity
│   ├── storage/              # rozhraní Repository + JSON implementace (atomické transakce s journalem)
│   ├── world-state/          # čisté funkce: kasa, milníky, rozhodnutí, kronika
│   ├── voting/               # sčítání, Evaluation Engine (splněno/nouzově), hlasy, closeVotingRound
│   ├── script-generator/     # prompt, Claude generátor, šablonový generátor, sestavení + QA, Markdown
│   ├── pipeline/             # smyčka dílu, audio, video (plán → vrstvy → render), balíček a publikace
│   ├── publisher/            # metadata, kapitoly, klipy, kvalita, náhled, balíček; DryRun + YouTube adaptér
│   ├── automation/           # stav běhu (fáze z faktů), záznamy běhů, run-pipeline, zámek, plánovač
│   ├── server/               # HTTP API + statický dashboard (node:http, bez frameworku)
│   ├── cli/                  # příkazová řádka
│   ├── app.ts                # fasáda / composition root (server i CLI používají jen ji)
│   └── config.ts             # konfigurace z proměnných prostředí
├── tests/                    # Vitest – vyhodnocení, ekonomika, hlasování, úložiště, generátor, audio, video, publikace, smyčka
├── docs/ARCHITECTURE.md      # datové modely, tok dat, jak rozšiřovat
└── docs/PUBLISHING.md        # ostré nahrávání na YouTube: co doplnit a jak
```

## Pravidla hry (bodová ekonomika)

Všechny váhy a limity jsou v [`config/economy.json`](config/economy.json):

| Interakce | Body do kasy | Limit |
|---|---|---|
| `vote` – hlas | 1 | 1× za kolo (podle `userId` **i** `sessionId`) |
| `like` | 1 | 1× za kolo |
| `comment` | 2 | 3× za kolo |
| `share` | 5 | 1× za kolo |
| `follow` – nový sledující | 10 | 1× navždy |
| boost hlasu | 1 za bod (`treasuryPointsPerBoost`) | max. `maxPerVote` = 5, platí se z konta fanouška |

- Fanoušek začíná s `wallet.startingPoints` body na kontě; po uzavření kola dostane `participationReward`,
  vítězná strana navíc `winBonus`. Váha hlasu = 1 + boost.
- Každá možnost má **cenu** (`cost`), **efekty** (`treasuryDelta`, `setFlags`, `unlockMilestoneIds`)
  a **nouzové řešení** (`fallback` s vlastní nižší cenou a efekty).
- Kolo má **cíl** (cenu vítězné možnosti) a **termín** `closesAt` (`round.durationHours` od otevření).
- **`closeVotingRound()`**: sečte hlasy a body kola → určí vítěze (většina vah; pod kvórem nebo při remíze
  výchozí = nejlevnější možnost, nebo `seeded-random` los) → **kasa ≥ cena?**
  - ano → odečte cenu, uplatní efekty, odemkne milníky, zapíše historii (`outcome: "funded"`),
  - ne → **nouzové řešení**: zaplatí jen jeho cenu (max. zůstatek – kasa nejde do mínusu), jeho efekty,
    zapíše historii (`outcome: "fallback"`),
  - → předá výsledek generátoru scénáře a z cliffhangeru dílu **založí další kolo**.
  Vše (svět, konta, obě kola, díl) se uloží **jednou atomickou transakcí** – když generování selže,
  nezmění se nic.
- **Milníky**: s prahem (`threshold`) se odemykají podle celkem vybraných bodů (`totalRaised`),
  bez prahu (`null`) jen rozhodnutím komunity (`unlockMilestoneIds`).
- Opakovaný požadavek se stejným `requestId` se nezapočte dvakrát (bezpečné opakování z webu).

## HTTP API

| Metoda | Cesta | Popis |
|---|---|---|
| GET | `/api/state` | Kompletní přehled (svět, postavy, aktivní kolo s průběžným sčítáním, díly, fanoušci) |
| GET | `/api/characters` | Postavy |
| GET | `/api/rounds`, `/api/rounds/:id` | Hlasovací kola |
| GET | `/api/economy` | Načtená konfigurace ekonomiky |
| POST | `/api/rounds` | Otevře vlastní kolo `{question, context, options:[{id,label,description,cost,effects?,fallback?}]}` |
| POST | `/api/rounds/:id/votes` | Hlas `{voterId, optionId, boost?, sessionId?}` |
| POST | `/api/rounds/:id/interactions` | Interakce `{userId, type: like\|comment\|share\|follow, sessionId?, requestId?, note?}` |
| GET | `/api/rounds/:id/preview` | Co by se stalo, kdyby se kolo uzavřelo teď |
| POST | `/api/rounds/:id/close` | `closeVotingRound` + vygeneruje díl + otevře další kolo |
| POST | `/api/rounds/:id/simulate` | Vývoj: náhodné hlasy `{count}` |
| POST | `/api/episodes/generate` | Totéž pro aktivní kolo `{roundId?}` (tlačítko „Uzavřít kolo a vygenerovat další díl“) |
| GET | `/api/episodes`, `/api/episodes/:id` | Díly (JSON) |
| GET | `/api/episodes/:id/markdown` | Scénář jako Markdown |
| POST | `/api/episodes/:id/audio` | Zvukové studio: namluví díl, změří stopáž, zapíše časovou osu |
| GET | `/api/episodes/:id/audio-manifest` | `audio-manifest.json` dílu |
| GET | `/api/episodes/:id/visual-plan` | Vizuální plán dílu (segmenty, postavy, kamera, tabule, titulky) |
| POST | `/api/episodes/:id/video` | Vizuály + render `{preview?: boolean, seconds?, from?}` → `episode.mp4` / `preview.mp4` |
| GET | `/media/<cesta>` | Vygenerované WAV/MP4/PNG/SRT/VTT/JSON/TXT/MD z `OUTPUT_DIR` (přehrávače, balíček) |
| GET | `/api/pipeline` | Stav pipeline: režim (dry-run/živě), publisher, běhy všech dílů |
| POST | `/api/pipeline/run` | run-pipeline `{episodeId?, closeNow?, until?, force?: ["audio","video","package","publish"], retry?}` |
| GET | `/api/episodes/:id/pipeline` | Běh dílu (fáze, kroky, chyba, schválení, publikace, historie) |
| GET | `/api/episodes/:id/package` | Publikační balíček, nebo náhled metadat/kapitol/klipů spočítaný z dat |
| POST | `/api/episodes/:id/package` | Připraví publikační balíček |
| POST | `/api/episodes/:id/approve`, `/reject` | Schválení / zamítnutí aktuálního balíčku `{by?, note?}` |
| POST | `/api/episodes/:id/publish` | Publikace přes adaptér `{dryRun?: true}` (výchozí podle `DRY_RUN`) |
| POST | `/api/episodes/:id/retry` | Zopakuje selhaný krok a pokračuje |
| POST | `/api/episodes/:id/produce` | Zkratka: run-pipeline pro jeden díl |
| GET | `/api/voters/:id` | Konto fanouška |
| POST | `/api/reset` | Vývoj: obnoví data ze seedu |

Chyby vrací `{"error": {"code", "message"}}` s odpovídajícím HTTP statusem (400/404/409/502/503 – např. `renderer_unavailable`, když chybí FFmpeg).

> MVP nemá autentizaci – `voterId` je jen přezdívka. Před veřejným nasazením je potřeba přihlášení
> fanoušků, rate-limiting a vypnutí vývojových endpointů (`/simulate`, `/reset`).

## Vývoj

```bash
npm run check       # typecheck + testy
npm test            # jen testy (Vitest)
npm run schemas     # přegeneruje JSON Schema v /schemas po změně modelů
```

> **Upgrade z kroku 1 nebo 2:** běhová data se starou verzí schématu se při startu automaticky zazálohují do
> `data/runtime.backup-v<verze>-<čas>/` a naplní znovu ze seedu. Krok 3 zvedl verzi na 3 (hlasové profily, vypravěč),
> krok 4 na 4 (vizuály lokací, výrazy postav, `episode.video`). Proměnné `STARTING_POINTS`,
> `PARTICIPATION_REWARD`, `WIN_BONUS` nahradil `config/economy.json`.

## Další kroky (roadmapa)

1. ~~**Audio**~~ – hotovo v kroku 3; dál: knihovna SFX a hudby podle značek v `audio-manifest.json`.
2. ~~**Obraz a render**~~ – hotovo v kroku 4; dál: vlastní asset pack (nebo vygenerovat přes OpenAI), pohyb úst podle hlasitosti, animované přechody.
3. ~~**Publikace a automatizace**~~ – hotovo v kroku 5; dál: TikTok/Instagram adaptér, zveřejnění klipů jako Shorts, plánované zveřejnění (`publishAt`), sběr hlasů z komentářů.
4. **Úložiště** – nová implementace `Repository` (SQLite/Postgres) místo JSON souborů.
5. **Komunita** – přihlášení fanoušků, časově omezená kola (`closesAt` + plánovač), hlasování z komentářů.

Podrobnosti o datových modelech a o tom, kam co doplnit: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
