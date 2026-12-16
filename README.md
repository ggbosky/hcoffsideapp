# HC Offside – interaktivní animovaný seriál s hlasováním komunity

MVP jádro pro seriál, jehož děj řídí fanoušci. Obsahuje **stav světa a klubové kasy**, **postavy**,
**hlasování a bodovou ekonomiku** (hlasy, lajky, komentáře, sdílení, sledující plní kasu; volby mají cenu
a nouzové řešení), **automatické uzavírání kol**, **zvukové studio** (hlasy přes ElevenLabs nebo **offline české hlasy Piper zdarma**,
vlastní hudba a zvukové efekty, finální mix, změřená stopáž, časová osa a audio manifest pro render), **vizuální vrstvu a automatickou střižnu**
(knihovna pozadí a postav s výrazy, zástupné obrázky, volitelné generování přes OpenAI Images, vizuální plán scén,
render MP4 přes FFmpeg s titulky, tabulemi a pohybem kamery), **generátor strukturovaného scénáře** (Claude API + offline šablona) a jednoduchý
**webový dashboard** i **CLI**. **Automatizace a publikace** (krok 5): stav běhu každého dílu s bezpečným
opakováním selhaného kroku, `run-pipeline` pro cron / GitHub Actions, publikační balíček (název, popis se shrnutím
hlasování a kasy, kapitoly z časové osy, tagy, klipy, náhledový obrázek, kontrola kvality), schvalování
a adaptéry publikace – výchozí **`DryRunPublisher`** (nic nenahraje) a připravený **`YouTubePublisher`**.
**Ladění kvality** (krok 6): kontrola tempa a délky dílu (vždy aspoň 8 min, cíl 9 min) s automatickým dělením dlouhých replik
na záběry se změnou výrazu a pozice, **automatický střih 2–4 krátkých klipů** (humor, zvrat, hlasovací výzva;
16:9 + 9:16, titulky a popisky), **import hlasů a interakcí z reálného světa** (webhook, export/API, ruční
formulář) a **přehled dílu** s náklady, časy kroků a historií hlasování. **Provoz** (krok 7): **rozpočtové stropy**
na díl a den pro Claude/TTS/obrázky (při překročení levnější režim nebo stop), **zálohy stavu světa** před každým
uzavřením kola s **návratem** (`rollback`), **kontrola kvality** před „video hotové“ / „čeká na schválení“
a oddělená prostředí **`dev` / `test` / `staging` / `prod`**. **Komunitní smyčka** (krok 8): **komunitní výzvy**,
**hlasování o detailech** (heslo na dresy, výběr postavy, soupeř speciálního zápasu), **milníky kasy** a **nápady
diváků** se schvalováním – schválené události se samy dostanou do scénáře dalšího dílu; **katalog nápadů**
(scény, zvraty, dilemata, nouzová řešení) s rotací proti opakování a **analytika** epizod a hlasování
(zapojení, poměry voleb, splněno vs. nouzově, délka videa, čas pipeline, ruční zásahy). **Vícekanálová distribuce**
(krok 9): dva **režimy dílů** nad jedním světem – **hlavní ~8min díl 16:9** s rekapitulací a **krátký denní díl
45–75 s na výšku 9:16** s hlasovací volbou na konci; každý díl jde vyrenderovat v obou poměrech stran s vlastním
rozložením postav, titulků a hlasovací výzvy v **bezpečných zónách mobilních aplikací**, a **publikační kalendář**
s frontou výstupů pro YouTube, Shorts, TikTok, Reels, Facebook a web (stav pro každou platformu, sloty, texty a CTA).

```
hlasy + interakce ──► closeVotingRound: vítěz → kasa stačí? ──► splněno / nouzové řešení ──► scénář dílu
        ▲                                                                   │
        └──────────── nové hlasování (cliffhanger z konce dílu) ◄──────────┘
                                                                            │
         kontrola tempa (~8 min, auto-split) ─► zvukové studio: repliky → WAV → stopáž → časová osa
                                                                            │
                    vizuální plán ─► střižna (FFmpeg) → episode.mp4 ─► krátké klipy 16:9 + 9:16
                                                                            │
         publikační balíček (metadata, kapitoly, klipy, kvalita) ─► ⏸ schválení ─► publikace (dry-run / YouTube)

  web / YouTube / Instagram / TikTok ─► webhook · export · ruční zadání ─► body do kasy + hlasy (váhy zdrojů)

  komunita: výzvy · hlasování o detailech · milníky · nápady ─► schváleno ─► podklady scénáře dalšího dílu
  katalog nápadů (scény, zvraty, dilemata, nouzová řešení) ─► rotace bez opakování ─► podklady scénáře
  analytika: zapojení, volby, délky, časy pipeline, ruční zásahy ─► report (CLI, dashboard, Summary)
```

> Ukázková data popisují fiktivní amatérský hokejový klub „HC Offside“. Celý svět (postavy, lokace,
> milníky, první hlasování) je v `data/seed/*.json` – přepiš ho a máš jiný seriál.

## Kompletní tok modulů

Každý díl prochází stejnými kroky. Server, CLI, plánovač i GitHub Actions volají jen fasádu `SeriesApp` (`src/app.ts`),
ta skládá moduly a hlídá zámek, rozpočet, zálohy a kontrolu kvality:

| # | Krok | Modul (`src/…`) | Vstup → výstup | Placené? | Pojistky (krok 7) |
|---|---|---|---|---|---|
| 0 | Prostředí a konfigurace | `config.ts`, `environment.ts`, `operations-config.ts` | `.env` + `config/*.json` → `AppConfig` | – | profil `APP_ENV`, značka `.environment.json` ve složce dat |
| 1 | Hlasy a interakce | `voting/`, `economy/`, `ingestion/` | hlasy z webu, CLI, webhooku, exportu → kolo + kasa | – | idempotence `requestId`, limity, stropy zdrojů |
| 2 | Uzavření kola | `voting/evaluation.ts`, `world-state/` | kolo → vítěz → splněno / nouzové řešení | – | **záloha `before_close`** před zápisem |
| 3 | Scénář dílu | `script-generator/`, `pipeline/episode-pipeline.ts`, `community-events/`, `story-library/` | výsledek kola + svět + **schválené komunitní události** + **nápady z katalogu** → `EpisodeScript` + další kolo | Claude (LLM) | **rozpočet** → při překročení šablonový generátor; QA ověří, že komunitní události v dílu opravdu jsou |
| 4 | Tempo a délka | `pacing/`, `pipeline/pacing-pipeline.ts` | scénář → report, automatické dělení replik | – | `PACING_ENFORCE=block` |
| 5 | Zvukové studio | `audio/`, `pipeline/audio-pipeline.ts` | repliky → WAV, stopáž, časová osa, `audio-manifest.json` | ElevenLabs (TTS) | **rozpočet** (odhad jen z neuložených klipů) → mock hlasy |
| 6 | Vizuály a střižna | `visual/`, `renderer/`, `pipeline/video-pipeline.ts` | plán scén + obrázky → `episode.mp4`, titulky | OpenAI Images | **rozpočet** → lokální knihovna; **kontrola kvality videa** |
| 7 | Publikační balíček | `publisher/`, `clips/`, `pipeline/publish-pipeline.ts` | video → metadata, kapitoly, klipy, náhled | – | **kontrola kvality balíčku** před „čeká na schválení“ |
| 8 | Schválení a publikace | `publisher/`, `automation/` | schválený balíček → dry-run účtenka / YouTube | – | živě jen v `prod` s `DRY_RUN=false` |
| 9 | Přehled dílu | `reporting/` | díl + běh + kola → `report.md` (náklady, časy, hlasování) | – | útrata v `budget-ledger.json` |
| 9b | Publikační kalendář | `distribution/` | díl + video + klipy → výstupy pro platformy, texty, sloty, stavy | – | `ready` + důvody, proč výstup na platformu nejde; zveřejněné se nemění |
| 10 | Analytika seriálu | `analytics/` | kola + díly + běhy + zásahy → `analytics.json`, `analytics.md` | – | zachová se při resetu i návratu (`removedAt`) |

Stav každého dílu (fáze, kroky, chyby, schválení) drží `automation/` – fáze se počítá z faktů na disku, takže
`run-pipeline` po pádu pokračuje tam, kde skončil. Neúspěšná kontrola kvality nebo rozpočet v režimu `block`
díl zastaví s jasnou hláškou; zbytek zůstane hotový a `retry` zopakuje jen selhaný krok.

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
npm run voices:install    # české hlasy zdarma (Piper, ~90 MB, jednou) – jde i tlačítkem v dashboardu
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
npm run cli -- audio               # namluví poslední díl, přidá hudbu a efekty, změří stopáž → episode-mix.wav
npm run cli -- voices              # stav hlasů (Piper); voices install = stáhne české hlasy
npm run cli -- plan                # vizuální plán posledního dílu (segmenty, kdo mluví, kamera, tabule)
npm run cli -- video --preview     # rychlý náhled: prvních 15 s v 960×540
npm run cli -- video               # vizuály + render celého dílu → output/episodes/ep-XXX/episode.mp4
npm run cli -- show                # vypíše poslední scénář jako Markdown
npm run cli -- pipeline            # stav pipeline: fáze dílů, kroky, chyby, schválení, publikace
npm run run-pipeline               # posune díly co nejdál bez člověka (zastaví se u schválení)
npm run cli -- package             # publikační balíček posledního dílu (metadata, kapitoly, klipy, kvalita)
npm run cli -- approve ep-001      # schválí balíček k publikaci
npm run cli -- publish ep-001      # publikace – výchozí DRY_RUN=true: jen účtenka, nic se nenahraje
npm run cli -- retry               # zopakuje selhaný krok (hotové části zůstanou)
npm run cli -- reset               # začne seriál znovu 1. dílem (data ze seed souborů, předtím záloha)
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
data/runtime/output/episodes/ep-001/
├── audio/lines/s01-sh02-l01-trener-bohous.wav   # klip každé repliky
├── audio/narration/intro.wav, outro.wav         # vypravěč
├── audio/scene-001.wav …                        # dialogová stopa scény (přesně na délku scény)
├── audio/episode-dialogue.wav                   # celý díl
└── audio-manifest.json                          # časová osa pro render (ukázka: data/examples/)
```

| Proměnná | Výchozí | Popis |
|---|---|---|
| `TTS_PROVIDER` | `auto` | `auto` (ElevenLabs, je-li klíč; pak Gemini, je-li `GEMINI_API_KEY`; pak Piper) / `elevenlabs` / `gemini` / `piper` / `mock` (tiché klipy, odhad délky podle znaků – zdarma, offline) |
| `ELEVENLABS_API_KEY` | – | Klíč k ElevenLabs |
| `GEMINI_API_KEY` | – | Klíč Google Gemini (hlas **Puck**, klíč zdarma na aistudio.google.com/apikey); přiřazení hlasů postavám: `config/audio.json › tts.gemini.voices` |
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
   ([popis struktury](assets/README.md)); co chybí, nakreslí **vestavěná kresba** (viz krok 12) (název lokace / postava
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
data/runtime/output/episodes/ep-001/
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
| `IMAGE_PROVIDER` | `auto` | `auto` (OpenAI, je-li klíč) / `openai` / `local` (jen knihovna + vestavěná kresba) |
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
data/runtime/output/episodes/ep-001/publish/
├── package.json          # vše strojově (metadata, kapitoly, klipy, kvalita, otisk)
├── title.txt, description.txt, tags.txt, chapters.txt
├── social.md             # krátký post (≤ 280), Instagram/TikTok/Shorts, komunita
├── quality-report.md     # kontrola videa a audia
├── review.md             # vše na jednom místě ke schválení
└── thumbnail.png         # náhledový obrázek 1280×720 (snímek z videa + název + „DÍL N“)
```

Krátké klipy vznikají při přípravě balíčku do `episodes/ep-001/clips/` (viz krok 6 níže).

- **Název** ze šablony (`{title} | {series} – díl {n}`) + varianty, **popis** s loglinem, shrnutím hlasování
  (procenta, splněno/nouzově), stavem kasy, milníky, kapitolami a výzvou k dalšímu hlasování; limity YouTube
  (název ≤ 100, popis ≤ 5000 znaků, tagy ≤ 500 znaků, bez `<` `>`).
- **Kapitoly** z časové osy scén: úvod, dějové bloky podle změn lokace (sousední scény na stejném místě se sloučí),
  hlasovací výzva; první `0:00`, každá ≥ 10 s (pravidla YouTube).
- **Klipy:** 2–4 úseky (humor, zvrat, hlasovací výzva) – podrobně v kroku 6.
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

V dashboardu: záložka **„📤 Výroba a publikace“** (fáze všech dílů, ▶ Spustit pipeline, odznak DRY-RUN / ŽIVĚ)
a v detailu dílu podzáložka **„📤 Publikace“** – kroky, náhled balíčku (název, tagy, kapitoly a klipy s přeskočením
ve videu, kontrola kvality, popis, texty pro sítě, náhledový obrázek) a tlačítka Připravit balíček / Schválit /
Zamítnout / Publikovat (dry-run) / Zopakovat krok.

### Kvalita dílu, klipy a hlasy z reálného světa (krok 6)

Nastavení je v **`config/production.json`** (tempo, zdroje hlasů, ceník) a v `config/publish.json › clips`.

**Kontrola tempa a délky** – `npm run cli -- pacing [ep-XXX] [--fix]`, panel „⏱ Tempo a délka“ v dashboardu:

- Běží **před namluvením** (odhad délky z textu: znaky/s, rychlost hlasu postavy, pauzy a vypravěč – sedí na
  změřené audio do ±10 %) a **po namluvení** znovu nad změřenými časy. Report `episodes/<id>/pacing-report.md`.
- Hlídá: délku proti cíli (`targetSec`, výchozí `series.targetEpisodeLengthSec` = 480 s; ±15 % varování,
  ±50 % chyba), **repliky bez střihu** (> 8 s nebo > 24 slov; nad 3× limit chyba), **monology** (víc než 3 repliky
  jedné postavy po sobě), **statická místa** (> 12 s bez střihu, nového mluvčího, scény nebo tabule),
  dlouhé záběry a scény, málo scén a záběry bez popsané akce. Výsledek: `pass/warn/fail` a skóre 0–100.
- `enforce: "warn"` (výchozí) jen upozorní; `"block"` (nebo `PACING_ENFORCE=block`) díl s chybou nenamluví.
- **Automatické dělení** (`autoSplit`, zapnuto): nový scénář se hned po vygenerování rozdělí – dlouhé repliky
  na věty/klauze, dlouhé záběry na kratší (≤ 12 s, ≤ 3 repliky); každý kus střídá typ záběru
  (detail → přes rameno → polocelek…), zrcadlí pozice postav a posluchači dostanou reakci (výraz), takže obraz
  pořád žije. `--fix` udělá totéž u existujícího dílu (u dílu s audiem/videem je zahodí – pipeline je vytvoří znovu).
- Šablonový generátor teď píše díly na ~8 minut (hlavní linka + vedlejší příběhy podle denní doby).

**Krátké klipy / upoutávky** – `npm run cli -- clips [ep-XXX] [--plan] [--force]`, automaticky v kroku balíčku:

```
data/runtime/output/episodes/ep-001/clips/
├── clips.json                 # výběr, časy, skóre, důvody, popisky, otisk (stejný vstup = nestříhá se znovu)
├── clip-01.mp4                # 16:9 z episode.mp4 (s vypálenými titulky dílu)
├── clip-01.vertical.mp4       # 9:16 pro Shorts/Reels/TikTok: rozmazané pozadí + hook nahoře + výzva dole
├── clip-01.srt, clip-01.vtt   # titulky klipu (časy od začátku klipu)
└── clip-01.txt                # název, popisek a hashtagy
```

- **humor** – nejvtipnější replika (pointa, výměna replik, gag), **zvrat** – peníze, rozhodnutí, silné emoce
  (víc ve druhé půlce dílu), **výzva** – konec dílu s otázkou a možnostmi dalšího hlasování.
- Délka `minSec`–`maxSec` (20–60 s), nepřekrývají se, přednostně z různých scén; počet `count` (0–4).
- Výběr funguje i bez videa (`--plan`, náhled v dashboardu) – časy se pak odhadnou.

**Hlasy a interakce z reálného světa** – rozhraní `VotesIngestionProvider` (`src/ingestion`):

| Provider | Zdroj | Jak |
|---|---|---|
| `WebhookOrFileProvider` | JSON soubor / export, HTTP endpoint, webhook | `cli ingest --file x.json` · `cli ingest --url https://…` · `POST /api/ingest/webhook` (hlavička `X-Ingest-Token` = `INGEST_WEBHOOK_TOKEN`) |
| `ManualBatchProvider` | ruční zadání souhrnů za kolo (síť bez API) | formulář „🌐 Hlasy a interakce ze sítí“ v kartě hlasování · `cli ingest-manual instagram like=120 comment=14 A=30 B=12` |

- **Formáty** (`data/examples/ingest-*.example.json`, schéma `schemas/ingestion-batch.schema.json`): kanonická
  dávka `{source, batchId, mode, votes, interactions, events}`, seznam dávek, seznam událostí, nebo „plochý“ export
  (`likes`, `comments`, `shares`, `subscribers_gained`, `poll: {A, B}` – aliasy se převedou).
- **Přepočet na body** podle vah z kroku 2 (`config/economy.json`): rozdíl proti minulému importu × body typu ×
  `multiplier` zdroje, se stropem `maxPointsPerRound`; hlasy z anket se přičtou k výsledku s vahou `voteWeight`.
  Výchozí: vlastní web 1×, YouTube/Instagram/Facebook 0,5×, TikTok 0,25×, hlas ze sítě váží 0,5.
- **Součty (`cumulative`, výchozí)**: opakovaný import nic nepřidá, oprava dolů body ubere (`adjustment` v kase);
  `delta` = přírůstek. Stejné `batchId` se nezapočte dvakrát.
- **Jednotlivé události** (vlastní web/API se známým uživatelem) jdou přes stejné hlasování a interakce jako
  dashboard: limity, osobní konta, idempotence přes `<zdroj>:<id události>`; neplatná událost se odmítne sama.
- `cli sources` – tabulka zdrojů a jejich součtů v kole. GitHub Actions: proměnná `INGEST_URL` (+ secret
  `INGEST_URL_TOKEN`) → import před každým během pipeline.

**Přehled dílu** – `npm run cli -- report [ep-XXX]`, panel „📊 Přehled dílu“, `episodes/<id>/report.md`
(automaticky po balíčku a publikaci, v GitHub Actions v Summary):

- **Náklady – odhad × skutečnost:** Claude (tokeny ze `generatedBy.usage` × ceník; šablona = 0), TTS (znaky jen
  nově namluvených klipů – cache je zdarma), generované obrázky, render (sekundy z `elapsedSeconds`). Ceník
  v `config/production.json › costs` (orientační – uprav podle tarifu).
- **Časy kroků** z historie běhu (součet pokusů, poslední běh, čistý čas práce), **hlasování** (kolo dílu
  i navazující kolo: hlasy z aplikace a ze sítí, body podle typu a zdroje, výsledek), **kasa a milníky**
  (pohyby k dílu, dosažené milníky, kolik chybí do dalšího), tempo a klipy.

| Proměnná | Výchozí | Popis |
|---|---|---|
| `PRODUCTION_CONFIG` | `./config/production.json` | Tempo a délka, zdroje hlasů (váhy, stropy), ceník |
| `PACING_ENFORCE` | – (`warn` z configu) | `block` = díl s chybou tempa se nenamluví |
| `INGEST_WEBHOOK_TOKEN` | – | Klíč pro `POST /api/ingest/webhook`; prázdné = webhook vypnutý |
| `INGEST_URL_TOKEN` | – | Bearer token pro `cli ingest --url` |
| `VIDEO_QUALITY` | – | `draft` = rychlý render 640×360 (CI, zkoušky) |

### Provoz, náklady, zálohy a prostředí (krok 7)

Vše se nastavuje v **[`config/operations.json`](config/operations.json)** (jiný soubor: `OPERATIONS_CONFIG`),
jednotlivé hodnoty jde přepsat proměnnými prostředí (tabulka níže).

```bash
npm run cli -- env                 # aktivní prostředí, složky dat a výstupů, režim API a publikace
npm run cli -- budget              # útrata dnes a za díly proti stropům, poslední rozhodnutí hlídače (--json)
npm run cli -- snapshot --note "před experimentem"   # ruční záloha stavu světa
npm run cli -- snapshots           # seznam záloh (nejnovější nahoře)
npm run cli -- rollback latest     # NÁHLED: co by se vrátilo (díly, kola, kasa, hlasy)
npm run cli -- rollback latest --yes   # návrat; předtím se uloží pojistná záloha before_rollback
npm run cli -- gate ep-001         # kontrola kvality videa a balíčku (exit 1 = neprošlo)
```

**Rozpočtové stropy (Budget Guard)** – `src/budget/`:

- Stropy **na díl** a **na den** (časové pásmo `budget.timezone`, výchozí Europe/Prague), celkem i zvlášť pro
  `llm` (Claude), `tts` (ElevenLabs) a `images` (OpenAI Images). Plus **limity rozsahu**: max. scén, replik,
  znaků k namluvení a generovaných obrázků na díl. `null` = bez stropu.
- **Před každým placeným krokem** se spočítá odhad podle ceníku z `config/production.json › costs`:
  scénář = odhad tokenů promptu a odpovědi, TTS = jen znaky klipů, které ještě nejsou v cache, obrázky = počet
  chybějících obrázků × cena. Odhad + dosavadní útrata > strop →
  - `mode: "fallback"` (výchozí): krok poběží **levněji** – šablonový generátor / mock hlasy (tiché klipy) /
    lokální knihovna a zástupné obrázky – a do poznámky dílu i historie běhu se zapíše proč,
  - `mode: "block"`: krok se zastaví s chybou `budget_exceeded` (HTTP 409) a hláškou, co a o kolik přetéká,
  - `mode: "off"`: jen evidence a varování.
- Skutečná útrata (tokeny z odpovědi Claude, znaky nově namluvených klipů, vygenerované obrázky) se zapíše do
  `DATA_DIR/budget-ledger.json` – z něj se počítají denní i dílové součty (záloha ji nepřepisuje).

**Zálohy a návrat (Snapshots & Rollback)** – `src/snapshots/`:

- Automatická záloha **před uzavřením hlasovacího kola** (= před zápisem nového dílu), před úpravou tempa
  (`pacing --fix`) a před `reset`. Obsahuje svět a kasu, postavy, fanoušky, všechna kola a díly
  (`DATA_DIR/snapshots/<id>.json`, kontrolní součet sha256). Drží se posledních `snapshots.keep` automatických
  záloh, ruční se nemažou.
- `rollback <ref>` (`latest`, `previous`, id nebo jeho jednoznačný začátek) nejdřív ukáže **rozdíl**
  (odstraněné/vrácené díly, znovu otevřená kola, kasa, hlasy), s `--yes` stav vrátí. Výstupy odstraněných dílů
  se nemažou, ale přesunou do `OUTPUT_DIR/rolled-back/`. Kolo, kterému mezitím vypršel termín, dostane
  `reopenGraceMinutes` navíc. Díl už **živě publikovaný** se vrátit nedá bez `--force`.
- V dashboardu záložka **„📈 Statistiky a provoz“**: rozpočet dne, tlačítko „💾 Záloha teď“ a seznam záloh s ⏪ návratem.

**Kontrola kvality před publikací (Quality Gate)** – `src/quality-gate/`:

- **Po renderu** (před stavem „video hotové“): audio manifest a mix existují a nejsou prázdné, každá replika má
  klip, MP4 má obraz i zvuk, délka videa odpovídá audiu (± `maxDriftSec`) i cíli dílu, titulky existují a jejich
  časová osa sedí, vizuální plán má **stejný počet scén jako časová osa** a scény jdou po sobě bez mezer.
- **Po balíčku** (před „čeká na schválení“): všechny soubory balíčku (metadata, popis, tagy, kapitoly, náhled,
  video, titulky, klipy) existují a mají minimální velikost, otisk balíčku sedí na aktuální video, kapitoly
  pokrývají celé video.
- `enforce: "block"` (výchozí) díl dál nepustí – fáze zůstane stát a chyba `quality_gate_failed` řekne, co
  chybí; `warn` jen upozorní. Výsledek je v `episode.qualityGate`, v panelu dílu a v
  `episodes/<id>/quality-gate.md`.

**Oddělená prostředí (`APP_ENV`)** – `src/environment.ts`:

| `APP_ENV` | Data a výstupy | Placená API | Živá publikace | Stropy |
|---|---|---|---|---|
| `dev` (výchozí) | `data/runtime` | ano | ne | 50 % |
| `test` (testy, CI) | `data/test` | **ne** – vždy šablona, mock hlasy, knihovna | ne | 0 (nic placeného) |
| `staging` | `data/staging` | ano | ne | 100 % |
| `prod` | `data/prod` | ano | **ano** (jen s `DRY_RUN=false`) | 100 % |

- Každá složka dat (a výstupů mimo ni) dostane značku `.environment.json`. Když ji pak omylem otevře jiné
  prostředí (např. testy nad ostrými daty), aplikace **odmítne start** (`environment_mismatch`).
- `DRY_RUN=false` mimo `prod` start odmítne; `reset` v `prod` jen s `--force` (a předtím se zazálohuje).
- Testy (Vitest) běží v dočasných složkách mimo `data/`; CI smoke test ověřuje profil `test` a odmítnutí cizí složky.
- Plánovaný workflow `pipeline.yml` běží jako `APP_ENV=prod` nad `data/runtime` (zachovaná cache běhů).

| Proměnná | Výchozí | Popis |
|---|---|---|
| `APP_ENV` | `dev` | `dev` / `test` / `staging` / `prod` (aliasy `development`, `production`, `ci`) |
| `OPERATIONS_CONFIG` | `./config/operations.json` | Rozpočet, zálohy, kontrola kvality, profily prostředí |
| `BUDGET_MODE` | – (`fallback`) | `fallback` / `block` / `off` |
| `BUDGET_DAILY_USD`, `BUDGET_EPISODE_USD` | – (config × `budgetScale`) | Přepis celkového denního / dílového stropu; `none` = bez stropu |
| `QUALITY_GATE` | – (`block`) | `block` / `warn` / `off` |
| `SNAPSHOTS` | – (`true`) | Automatické zálohy zapnuto / vypnuto |


### Komunita, katalog nápadů a analytika (krok 8)

Nastavení v **[`config/community.json`](config/community.json)** (`COMMUNITY_CONFIG`), katalog v
**[`config/story-library.json`](config/story-library.json)** (`STORY_LIBRARY`).

```bash
npm run cli -- community                         # přehled událostí + co půjde do příštího dílu
npm run cli -- community poll "Nápis na dresy" "Za Boženu!" "Led je náš" [--field text|character|match|location] [--hours 72] [--min-votes 3]
npm run cli -- community vote 5 pepa 1           # hlas pro 1. možnost (ID události stačí číslem: 5 = ce-5-…)
npm run cli -- community suggest 5 pepa "Puk a pivo"   # vlastní návrh diváka do hlasování
npm run cli -- community close 5 [--force]       # uzavře hlasování → výsledek jde do dalšího dílu
npm run cli -- community challenge "Sdílejte zápas" --metric share --target 50 --reward "Bohouš si oholí knír"
npm run cli -- community match "Zápas s hasiči" "Exhibice pro charitu" --options "Hasiči" "Policie"
npm run cli -- community milestone "Křest dresů" --milestone nove-dresy      # nebo --total 500
npm run cli -- community idea "Offík má strach z rolby" --by zuzka --platform instagram
npm run cli -- community approve 6 | reject 6     # moderace nápadů diváků
npm run cli -- library                           # co z katalogu nápadů dostane příští díl (a co je „nedávno použité“)
npm run cli -- analytics [--json] [--save]       # report zapojení, voleb, délek, pipeline a zásahů (→ output/analytics.md)
```

**Komunitní události** – `src/community-events/`, uložené ve stavu světa (`world.community`), takže je pokrývají
zálohy i návrat:

| Typ | Co to je | Kdy je „připraveno do dílu“ | Co udělá scénář |
|---|---|---|---|
| `detail_vote` | hlasování o detailu nad rámec A/B: heslo/nápis, výběr postavy, místa, detailu | po uzavření hlasování (ručně, nebo po termínu; min. počet hlasů) | vítězná hodnota se v dílu objeví doslova (transparent, dres, postava dostane hlavní roli) |
| `special_match` | speciální zápas (soupeř může být hlasováním) | po schválení / uzavření hlasování | scéna zápasu |
| `challenge` | komunitní výzva: N sdílení / lajků / bodů / hlasů za čas | jakmile se cíl splní (počítá se z kol i importu ze sítí) | splněná odměna (např. oholený knír) |
| `milestone` | událost navázaná na milník kasy nebo celkovou vybranou částku | jakmile kasa milník dosáhne | slavnostní scéna (křest dresů…) |
| `idea` | nápad diváka | po schválení editorem (`ideas.requireApproval`) | scéna podle nápadu s poděkováním autorovi |

- Do jednoho dílu jdou nejvýš `events.maxPerEpisode` (výchozí 2) události – podle priority (milníky 3), pak podle stáří;
  zbytek počká na další díl. Generátor (Claude i šablona) dostane **závaznou instrukci** pro každou událost a po
  napsání dílu se **zkontroluje**, že v něm opravdu je (`episode.community`, jinak QA varování „Komunita: …“).
- Zapracované události se v téže transakci jako díl označí `used` (s číslem dílu). Limity: max. otevřených
  událostí, max. návrhů na diváka, délka textů – vše v `config/community.json`.
- V dashboardu záložka **„🤝 Komunita“**: co půjde do příštího dílu, hlasování s průběžnými výsledky, návrhy diváků,
  postup výzev, schválit/zamítnout, formulář pro novou událost a náhled katalogu nápadů. Seed obsahuje 4 ukázkové
  události (hlasování o nápisu na dresy, výzvu, milník „Křest nových dresů“ a nápad diváka).

**Katalog nápadů** – `src/story-library/` + `config/story-library.json`: záložní **scény**, **zvraty**, **hlasovací
dilemata** (s cenou, efekty a nouzovým řešením) a **nouzová řešení**. Před každým dílem se vybere pár nápadů,
které splňují podmínky světa (`requires`: postavy, lokace, příznaky), **neobjevily se posledních `cooldownEpisodes`
dílů** a nemají stejné štítky jako nedávné díly. Claude je dostane jako inspiraci (plus seznam „nedávno použité –
neopakuj“), šablona je použije přímo (scéna, zvrat, dilema pro další hlasování). Použití se zapisuje do
`world.community.libraryUsage`.

**Analytika** – `src/analytics/`, `DATA_DIR/analytics.json` (zapisuje se po uzavření kola, každém kroku pipeline,
publikaci a návratu; reset ani návrat ji nemažou – odstraněné díly zůstanou s `removedAt`):

- **Kola:** hlasy z aplikace a ze sítí, různí hlasující, body podle typu a zdroje, interakce, **poměr možností**
  (podíl na váze), vítěz a náskok, splněno / nouzově a pokrytí ceny kasou.
- **Díly:** volba a výsledek, **délka videa** (nebo audia / odhadu) proti cíli, skóre tempa, **čas pipeline**
  (čistá práce i celkový čas, chyby, pokusy), kontrola kvality, náklady, komunitní události (zapracováno / celkem),
  **odezva** = zapojení v kole, které díl otevřel.
- **Ruční zásahy:** zapisují se úprava tempa, návrat na zálohu, ruční import hlasů, vynucený přepočet kroku,
  nová kontrola kvality, reset, moderace komunity; z historie běhů se počítají opakování po chybě (spuštěná
  člověkem, ne plánovačem) a zamítnutí balíčku.
- **Report** (`cli analytics`, karta „📈 Analytika epizod“, `GET /api/analytics?format=md`, GitHub Summary):
  souhrn, srozumitelné závěry („nejvíc zapojení přineslo…“, „nejvíc ručních zásahů vzniká v…“), kola a možnosti
  podle zapojení, tabulka dílů, zásahy podle oblasti a druhu, komunita (míra zapracování, odezva dílů s komunitní
  událostí a bez ní).

| Proměnná | Výchozí | Popis |
|---|---|---|
| `COMMUNITY_CONFIG` | `./config/community.json` | Limity událostí, hlasování, nápadů a výzev; rotace katalogu |
| `STORY_LIBRARY` | `community.library.file` (`./config/story-library.json`) | Katalog nápadů pro scénáře |


### Formáty dílů a vícekanálová distribuce (krok 9)

Režimy dílů v **[`config/production.json`](config/production.json) › `formats`**, profily renderu (16:9 / 9:16)
v **[`config/visual.json`](config/visual.json) › `profiles`**, platformy a sloty v
**[`config/distribution.json`](config/distribution.json)** (`DISTRIBUTION_CONFIG`).

```bash
npm run cli -- formats                           # režimy, cílové délky, poměry stran, co dostane příští díl
npm run cli -- close --mode daily_short          # krátký denní díl 45–75 s (9:16), kolo 24 h – jen když je zapnutý (formats.daily_short.enabled)
npm run cli -- close --mode full_episode         # hlavní díl ≥ 8 min (16:9) s rekapitulací krátkých dílů   (--full)
npm run cli -- video ep-003                      # hlavní video v poměru podle formátu dílu
npm run cli -- video ep-003 --format 9:16        # + varianta na výšku → episode-9x16.mp4 (stejné audio a titulky)
npm run cli -- plan ep-003 --format 9:16         # vizuální plán varianty (rozložení, bezpečné zóny)
npm run cli -- distribution plan ep-003          # výstupy a texty pro platformy → output/episodes/ep-003/distribution/
npm run cli -- distribution                      # kalendář (filtry --episode, --platform, --status, --json)
npm run cli -- distribution schedule ep-003      # všechny připravené výstupy dílu do nejbližších volných slotů
npm run cli -- distribution schedule ep-003:tiktok:teaser --at 2026-12-20T18:00:00+01:00
npm run cli -- distribution publish ep-003:tiktok:teaser --url https://…   # v DRY_RUN jen záznam
npm run cli -- distribution skip ep-003:web:full_episode --note "web až po premiéře"
npm run cli -- distribution unschedule ep-003:tiktok:teaser
npm run cli -- distribution show ep-003:youtube:full_episode               # texty výstupu
```

| | Hlavní díl (`full_episode`) | Krátký denní díl (`daily_short`) |
|---|---|---|
| Délka | **nejméně 8 min** (`minSec` 480), cíl 9 min, max. 12 min | 45–75 s, cíl 60 s |
| Výchozí stav | zapnutý (`enabled: true`) | **vypnutý** (`enabled: false`) – každý díl má mít aspoň 8 minut |
| Hlavní poměr stran | 16:9 (1920×1080) | 9:16 (1080×1920) |
| Děj | víc lokací a dialogů, zvrat, komunitní události, **rekapitulace** krátkých dílů od minulého hlavního dílu | max. 3 scény, rychlý spád (kratší repliky a záběry), max. 1 komunitní událost, na konci jasná volba A/B „Hlasujte hned“ |
| Hlasovací kolo | `economy.round.durationHours` | 24 h (`formats.daily_short.roundHours`) |
| Vypravěč | úvod + „Minule jste viděli…“ | „krátký díl N“, výzva „Hlasujte hned“ |
| Klipy | 2–4 klipy 16:9 + 9:16 | žádné (díl sám je krátké video) |

- **Oba režimy sdílí jeden svět** – stejné číslování dílů, kasa, příznaky, kronika (`storyLog` si pamatuje formát)
  i hlasovací kola: krátký díl navazuje na výsledek předchozího kola a hlavní díl shrne, co se stalo v krátkých.
  Bez volby rozhoduje `formats.default` (`full_episode`, `daily_short`, nebo `auto` = každý `fullEvery`-tý díl hlavní).
- **Rozložení 9:16** (`src/visual/layout.ts`): obličeje postav, titulky, tabule a hlasovací karty se drží v bezpečné
  zóně (6–86 % šířky, 10–78 % výšky) mimo horní lištu, sloupec tlačítek vpravo a spodní popisek TikToku / Reels /
  Shorts; postavy jsou větší a rovnoměrně rozestavené, titulky mají užší řádky. Druhý poměr stran se renderuje
  jako **varianta** (`episode.video.variants`) – nemění stav pipeline ani hlavní video.
- **Publikační kalendář** (`src/distribution/`, `DATA_DIR/distribution.json`): pro každý díl hlavní video
  (16:9 na YouTube/Facebook/web, krátký díl 9:16 na Shorts/TikTok/Reels/Facebook/web) a u hlavního dílu
  **upoutávka 9:16** (svislý klip s hlasovací výzvou, jinak varianta 9:16). Každá platforma má vlastní stav
  `prepared` → `scheduled` → `published` (nebo `skipped`), termín, URL a historii; YouTube převezme stav
  z publikační pipeline. Kalendář se obnoví sám po renderu videa, přípravě balíčku a publikaci (`autoPlan`),
  volitelně rovnou naplánuje do slotů (`autoSchedule`).
- **Texty pro platformy** se uloží do `output/episodes/<id>/distribution/<platforma>-<výstup>.txt` (+ `.json`,
  `index.json`) a přehled do `output/distribution-calendar.md`: hlavní video = název s číslem dílu, synopse,
  rekapitulace, kapitoly, výzva k hlasování s odkazem (`publish.metadata.voteUrl`) a připnutý komentář; krátké
  video = háček + volba A/B + „Hlasujte hned“ + hashtagy. Délky názvů a popisků podle limitů platformy.
- V dashboardu: **volba režimu** u tlačítka „Uzavřít kolo“ (jen když je zapnutý víc než jeden režim), **volba poměru
  stran** v záložce dílu 🎬 Video (hlavní / varianta, plán i přehrávač) a **„📅 Publikační kalendář“** v záložce
  📤 Výroba a publikace (stav podle platforem, naplánovat, zveřejnit, vynechat, vrátit, texty).

| Proměnná | Výchozí | Popis |
|---|---|---|
| `DISTRIBUTION_CONFIG` | `./config/distribution.json` | Platformy (co přijímají, poměr stran, max. délka, limity textů, hashtagy, sloty), časové pásmo, CTA |

### Délka a kvalita dílu, start od 1. dílu, přehledný dashboard (krok 10)

- **Každý díl má nejméně 8 minut** (`config/production.json` › `formats.full_episode`: `minSec` 480, cíl `targetSec` 540,
  `maxSec` 720; `pacing.minSec` 480). Minimum hlídají tři místa:
  - **scénář** – Claude dostane povinné minimum, počet scén a replik pro danou délku; když napíše kratší díl, aplikace ho
    **jednou nechá přepsat** s konkrétním pokynem („přidej zhruba N s děje“) a ponechá delší verzi. Offline šablona
    přidává vedlejší příběhy (15 různých), dokud díl nemá rezervu nad minimem;
  - **kontrola tempa** – díl pod minimem je chyba (`too_short`, ❌) i tehdy, když je v toleranci od cíle;
  - **kontrola kvality videa** – kontrola „Minimální délka dílu“ (`video.minLength`) zastaví díl kratší než 8 minut.
- **Krátký denní díl je ve výchozím stavu vypnutý** (`formats.daily_short.enabled: false`) – nedá se zvolit
  v dashboardu ani v CLI (`close --mode daily_short` vrátí srozumitelnou chybu). Zapneš ho přepsáním na `true`.
  Svislé video 9:16 (upoutávky, varianta dílu) funguje dál.
- **Seriál začíná 1. dílem** – výchozí data (`data/seed/`) mají prázdnou kroniku, kasu 120 puků z klubové tomboly
  a otevřené hlasování „o 1. dílu“. Změna verze dat (`schemaVersion` 5) při prvním spuštění **sama** zazálohuje
  stará data (`data/runtime.backup-v4-*`) a začne znovu; ručně kdykoli `npm run cli -- reset` nebo „↺ Začít znovu“.
- **Dashboard v záložkách** (v kroku 11 zjednodušený – viz níže) – nahoře stav (díl, kasa, odpočet hlasování) a sekce:
  🗳 **Hlasování** (otázka, volby, hlasy, uzavření kola; pro nový seriál krátký návod),
  🎬 **Díly** (seznam dílů; detail má podzáložky 📋 Přehled · 📜 Scénář · 🎙 Zvuk · 🎬 Video · 📤 Publikace),
  📤 **Výroba a publikace** (pipeline, kalendář), 🤝 **Komunita**, 🏒 **Klub** (kasa, milníky, historie, fanoušci,
  postavy), 📈 **Statistiky a provoz** (analytika, rozpočet, zálohy). Vybraná záložka se pamatuje
  (a jde odkázat adresou, např. `http://localhost:3000/#dily`); po uzavření kola se otevře nový díl.

### Kvalitní zvuk zdarma, pilotní díl, střih pro sledovanost a Studio (krok 11)

- **Hlasy zdarma a offline – Piper.** `npm run voices:install` (nebo v dashboardu 🏠 Studio › „⬇ Stáhnout české
  hlasy zdarma“) stáhne oficiální [Piper TTS](https://github.com/rhasspy/piper) a český hlas `cs_CZ-jirka-medium`
  (licence CC0) do `tools/piper/` (není v gitu). Pak se hlasy vyberou samy: `TTS_PROVIDER=auto` = ElevenLabs, je-li
  klíč → **Piper, je-li stažený** → jinak tiché repliky. Postavy se odliší výškou, barvou a tempem hlasu
  (`config/audio.json` › `tts.piper.voices`: `pitch` v půltónech, `formant`, `lengthScale`, `gainDb`); emoce
  repliky mění tempo a dynamiku. Výstup prochází FFmpegem (posun výšky, EQ, komprese) a má 24 kHz mono.
  Nejlepší kvalitu dál dává ElevenLabs (`ELEVENLABS_API_KEY`).
- **Hudba a zvukové efekty** se generují přímo v aplikaci (bez stahování a licencí): znělka, podkres scén
  a napínavá hudba, ~20 druhů efektů (přechody, píšťalka, puk, dav, potlesk, telefon, dveře, rolba, déšť…) podle
  poznámek ve scénáři. Hudba se pod řečí ztiší (ducking). Výsledkem je **`audio/episode-mix.wav`** (hlasy + hudba +
  efekty), který použije render videa. Nastavení: `config/audio.json` › `music`, `sfx`.
- **Pilotní (1.) díl** představí klub a **každou mluvící postavu** (jméno, role, typická hláška), rivala a to, že
  o všem rozhoduje komunita. Claude dostane totéž jako povinný pokyn.
- **Retence (watch time):** každý díl začíná **háčkem** (pole `hook` – první věta vypravěče, teaser nejsilnějšího
  momentu) a **cold openem** (15–30 s ochutnávka, pak „o den dřív…“). Úvodní titulní karta ukazuje háček místo
  popisu. Na emotivních replikách střih **přiblíží obraz** (punch-in, `config/visual.json` › `camera.punchInZoom`,
  `punchInGapSec`). Větší titulky (16:9 i 9:16). Konec dílu = **end screen** s volbami A/B a výzvou
  „napište A nebo B do komentářů · odebírejte“; vypravěč totéž řekne.
- **Klipy na sítě (Shorts, TikTok, Reels):** svislá verze víc přiblíží obraz na postavy (ořez ~12 % po stranách
  místo malého pruhu), háček nahoře, výzva dole; klip se zvratem používá háček dílu.
- **Dashboard 🏠 Studio** (nová úvodní záložka): průvodce Hlasování → Scénář → Zvuk → Video → Publikace,
  **jedno velké tlačítko na další krok** („Uzavřít hlasování a napsat díl“ → „🎬 Vyrobit díl (zvuk + video)“ →
  „Zkontrolovat a publikovat“), stav hlasů s instalací jedním klikem a přehrávač posledního dílu. Méně záložek:
  🏠 Studio · 🗳 Hlasování · 🎬 Díly · 📤 Publikace · ⚙️ Další (komunita, klub a postavy, statistiky a provoz).
  Pokročilé věci (hlasy ze sítí, interakce, stopy scén) jsou sbalené.

### Vestavěná kresba, titulky a texty pro sledovanost (krok 12)

- **Vizuál bez jediného souboru.** Dřív se bez obrázků v `assets/` kreslily šedé zástupné figurky s popiskem. Teď aplikace
  kreslí sama (`src/visual/art/`, čisté SVG → PNG, žádné API): všech sedm postav seriálu je ručně navržených
  (trenér s píšťalkou a termoskou, brankář s maskou s cihlami, kapitánka s céčkem, pokladník s kalkulačkou,
  správce s francouzákem, rival ve zlatém, bobr Offík) a každá má osm výrazů a gesta (mluví, překvapení, vztek…).
  Pozadí mají lokace `zimni-stadion`, `satna`, `hospoda-modra-cara`, `kontejner-klubu`, `stadion-zlaty-puk`; úvod a hlasování
  mají vlastní pozadí s reflektory. Nová postava / lokace bez návrhu dostane obecnou kresbu z palety v datech.
  Soubor v `assets/` má vždy přednost; v přehledu dílu se počítá jako „vestavěná kresba“, ne jako závada.
- **Titulky jako v krátkých videích:** velké tučné písmo s tlustým obrysem, jméno mluvčího v jeho barvě, jen jemné
  ztmavení dole místo krabice přes obraz.
- **Kratší úvod:** vypravěč řekne jen háček a číslo dílu (`config/audio.json › narration`), název dílu je na kartě.
  Divák je ve scéně za pár vteřin. Výzva na konci říká konkrétně, co udělat (napsat volbu do komentářů).
- **Texty podle marketingových pravidel** (viz [docs/MARKETING.md](docs/MARKETING.md)): popis videa začíná háčkem a výzvou
  k hlasování (první dva řádky vidí divák před „Zobrazit více“), háčky klipů jsou kontrastní nebo příběhové, bez
  emoji odrážek a bez vět typu „Souhlasíte?“. Kontrola kvality (`copy.tells`) varuje před strojovými frázemi
  (dlouhá pomlčka, „nejde o X, ale o Y“, „nenechte si ujít“…).

### Vlastní hlas: Word scénář → nahrávka → hotový díl (krok 13)

Díl můžeš namluvit sám a nepotřebuješ žádnou TTS službu ani klíč:

1. V dashboardu otevři díl → **Zvuk → 🎤 Namluvím sám → Stáhnout Word scénář**. Soubor `.docx` obsahuje úvod, scény, repliky
   s jmény postav (barevně), pokyny k projevu v závorkách, závěrečnou výzvu, návod k nahrávání a odhad délky hotového dílu.
2. Přečti ho do mikrofonu **jako jednu nahrávku** (telefon, Audacity…) a mezi větami udělej pauzu zhruba 1,5 s, mezi scénami 3,5 s.
3. **Nahrát nahrávku** (MP3, WAV, M4A, OGG…). Aplikace ji převede (FFmpeg), najde pauzy a rozstřihá ji na repliky
   (`src/audio/alignment.ts`: hranice se vybírají tak, aby délka každého kusu seděla k délce věty a řez padl do pauzy;
   chybí-li pauza, řez se odhadne podle délky textu a hlásí se jako „odhadnutý střih“). Kusy projdou stejnou výrobou
   jako syntetický hlas: časová osa, hudba, efekty, mix a video. Hlas se v manifestu vede jako `recorded`.
4. **Minimálně 8 minut:** nahrávka bývá kratší než syntetický hlas. Když by díl vyšel pod minimum, aplikace jen tolik, kolik je
   třeba, prodlouží pauzy mezi větami (nejvýš na 1,2 s), potom dohrání záběrů (nejvýš 1,6 s). Nestačí-li ani to, řekne přesně,
   kolik chybí, a že máš číst pomaleji. Odhad dostaneš už ve Wordu, před nahráváním.
5. Špatně rozstřižené místo: u karty je seznam vět ke kontrole a políčko **Nejkratší pauza** – změníš ho a klikneš **Přestřihnout**
   (bez nového nahrávání). Změní-li se scénář, aplikace to pozná a požádá o novou nahrávku.

Soubory: `OUTPUT_DIR/episodes/<id>/recording/` (`original.*`, `recording.wav`, `clips/*.wav`, `recording.json`). API:
`GET /api/episodes/:id/voiceover.docx`, `GET|POST /api/episodes/:id/recording`, `POST /api/episodes/:id/recording/realign`.
Nahrávka je bez poplatků, nejde přes rozpočet a v ukázce na GitHub Pages ji nahrát nejde (stáhnout Word ano).

### Živější video, AI postavy, hudba a promo (krok 15)

Postup dílu zůstává stejný: **Word scénář → namluvíš → nahraješ MP3 → aplikace dodělá video.** Nově s tvým hlasem pracuje i obraz:

- **Pusa podle hlasu (lip-sync).** Mluvící postava otvírá a zavírá pusu podle hlasitosti tvé nahrávky (po slabikách)
  a při otevřené puse se lehce „nadechne“. Funguje s nahrávkou i se syntetickým hlasem (`src/visual/voice.ts`).
- **Karaoke titulky.** Velké tučné titulky s obrysem, právě vyslovované slovo svítí žlutě (časování slov podle hlasu),
  jméno mluvčího jako barevná samolepka (`config/visual.json › subtitles.karaoke`, `highlightColor`).
- **Přechody mezi scénami.** Místo stmívačky přes obraz přejede pruh v klubových barvách s nápisem HC OFFSIDE a pod ním
  zazní švih (`transitions.stinger`, `stingerSec`).
- **Vlastní hudba.** Dej skladby do `assets/music/` – název začíná `znelka…`/`theme…` (úvod a výzva), `podkres…`/`bed…`
  (pod scénou) nebo `napeti…`/`tension…` (akce). Nahradí generovanou hudbu, ztlumí se pod řečí, víc skladeb se v dílech
  střídá. Používej hudbu bez autorských nároků (např. YouTube Audio Library).
- **Promo obchodu a sítí** (`config/promo.json`): vypravěč na konci dílu řekne promo větu (je i ve Word scénáři),
  posledních 6 s videa je karta „Podpoř HC Offside“ s odkazem na Offside Store a sítěmi, odkazy jsou v popisu YouTube
  i v popiscích pro TikTok/Reels/Facebook. **Doplň `url` a `handle` svých sítí** – síť bez adresy se nezobrazí.
- **AI postavy a prostředí.** Vestavěná vektorová kresba je jen základ. V dashboardu (díl → Video → **🎨 AI postavy
  a prostředí**) se jednou vygeneruje balíček malovaných obrázků ve stylu vesnického kresleného seriálu: pozadí všech
  lokací, každá postava v 8 výrazech + se zavřenou pusou (pro lip-sync). Ukládá se do `assets/` a používá ve všech dílech.
  Nastavení: do `.env` dej `IMAGE_PROVIDER=gemini` (klíč `GEMINI_API_KEY` už máš) a restartuj. Gemini kreslí postavy
  na zelené pozadí, aplikace ho odklíčuje (FFmpeg) a ořízne. Obrázky z Gemini jsou **placené (~0,04 USD/kus, balíček
  zhruba 3 USD)**; generuje se po dávkách po 12, každou dávku spouštíš tlačítkem a hlídá ji rozpočet. Nepovedený obrázek
  smaž z `assets/characters/<postava>/` a vygeneruj znovu. API: `GET|POST /api/assets/pack`.

## Proměnné prostředí (přehled)

Úplný a okomentovaný seznam je v [`.env.example`](.env.example) – zkopíruj ho do `.env`. Žádná proměnná není
povinná: bez klíčů běží vše offline (šablona, české hlasy Piper – po `npm run voices:install` – jinak tiché repliky,
hudba a efekty, zástupné obrázky, dry-run publikace).

| Oblast | Proměnné |
|---|---|
| Prostředí a data | `APP_ENV`, `PORT`, `DATA_DIR`, `SEED_DIR`, `OUTPUT_DIR` |
| Scénář (Claude) | `ANTHROPIC_API_KEY`, `CLAUDE_MODEL`, `CLAUDE_EFFORT`, `CLAUDE_MAX_TOKENS`, `SCRIPT_GENERATOR`, `SCRIPT_FALLBACK_ON_ERROR` |
| Ekonomika a kola | `ECONOMY_CONFIG`, `AUTO_CLOSE_CHECK_SEC` |
| Zvuk | `AUDIO_CONFIG`, `TTS_PROVIDER` (`auto` / `elevenlabs` / `gemini` / `piper` / `mock`), `ELEVENLABS_API_KEY`, `GEMINI_API_KEY`, `PIPER_DIR` |
| Obraz a render | `VISUAL_CONFIG`, `VISUAL_ASSETS_DIR`, `IMAGE_PROVIDER` (`auto` / `local` / `openai` / `gemini`), `OPENAI_API_KEY`, `PROMO_CONFIG`, `FFMPEG_PATH`, `FFMPEG_JOBS`, `VIDEO_QUALITY` |
| Publikace a automatizace | `PUBLISH_CONFIG`, `DRY_RUN`, `PUBLISHER`, `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REFRESH_TOKEN`, `PIPELINE_AUTORUN_SEC`, `PIPELINE_TRIGGER` |
| Kvalita a import hlasů | `PRODUCTION_CONFIG`, `PACING_ENFORCE`, `INGEST_WEBHOOK_TOKEN`, `INGEST_URL_TOKEN` |
| Provoz (krok 7) | `OPERATIONS_CONFIG`, `BUDGET_MODE`, `BUDGET_DAILY_USD`, `BUDGET_EPISODE_USD`, `QUALITY_GATE`, `SNAPSHOTS` |
| Komunita a katalog (krok 8) | `COMMUNITY_CONFIG`, `STORY_LIBRARY` |
| Formáty a distribuce (krok 9) | `DISTRIBUTION_CONFIG` (režimy dílů v `config/production.json`, profily 16:9 / 9:16 v `config/visual.json`) |

Klíče (`*_API_KEY`, `YOUTUBE_*`, `INGEST_*_TOKEN`) patří jen do `.env` nebo do GitHub Secrets – nikdy do repozitáře.

## Jak přidat novou postavu

1. **Data:** přidej záznam do [`data/seed/characters.json`](data/seed/characters.json) – `id` (malými písmeny,
   s pomlčkami), jméno, roli, popis, povahu, hlášky, **omezení** (co postava nikdy neudělá), vztahy, `canSpeak`,
   `status: "active"`. Validuje se schématem `CharacterSchema` (`src/domain/character.ts`,
   [`schemas/character.schema.json`](schemas/character.schema.json)).
2. **Hlas:** `voice` – `voiceId` z ElevenLabs, popis, jazyk, rychlost a styl. Bez klíče stačí cokoli (mock).
   Chybějící `voiceId` se ohlásí ještě před prvním placeným voláním.
3. **Vzhled:** `visual` – paleta, popis stylu a cesty k výrazům; obrázky ulož do
   `assets/characters/<id>/neutral.png` (+ `talking.png`, …). Co chybí, nakreslí vestavěná kresba nebo
   OpenAI Images (viz [`assets/README.md`](assets/README.md)).
4. **Do běžícího seriálu:** seed se načítá jen do prázdné složky dat. V `dev` stačí `npm run cli -- reset`;
   v `staging`/`prod` nejdřív `npm run cli -- snapshot`, pak reset s `--force` (nebo postavu doplň do
   `DATA_DIR/characters.json` ručně) – kdyby něco nesedělo, `rollback latest`.
5. **Šablonový generátor** (offline režim) má obsazení vedlejších příhod podle rolí v
   `src/script-generator/template-generator.ts › cast` – chceš-li novou postavu i v nich, přiřaď ji tam.
   Claude ji dostane automaticky (ID aktivních postav jsou v enumu povoleného obsazení).
6. **Ověř:** `npm run cli -- characters`, `npm run cli -- close` a `npm run check`.

## Jak přidat nový nástroj (službu, poskytovatele)

Každá postprodukční fáze je rozhraní; nová služba = nová třída + jedna volba ve „továrně“. Pipeline, stav běhu,
rozpočet, zálohy i kontrola kvality pak fungují beze změny.

| Chci přidat | Rozhraní | Továrna / registrace |
|---|---|---|
| jiné LLM / generátor scénáře | `ScriptGenerator` (`src/script-generator/types.ts`) | `createScriptGenerator` (`src/script-generator/index.ts`) + `SCRIPT_GENERATOR` v `src/config.ts` |
| jinou TTS službu | `TTSProvider` (`src/audio/tts-provider.ts`) | `createTTSProvider` (`src/audio/index.ts`) + `TTS_PROVIDER` |
| jiný generátor obrázků | `ImageClient` / `VisualAssetProvider` (`src/visual/`) | `createVisualAssetProvider` (`src/visual/index.ts`) |
| jinou střižnu | `VideoRenderer` (`src/renderer/video-renderer.ts`) | `createVideoRenderer` |
| novou platformu publikace | `EpisodePublisher` (`src/publisher/types.ts`) | `createEpisodePublisher` + výčet `PUBLISHER` |
| nový zdroj hlasů ze sítě | `VotesIngestionProvider` (`src/ingestion/types.ts`) | zdroj v `config/production.json › ingestion.sources` |
| jiné úložiště | `Repository` (`src/storage/repository.ts`, vč. `exportState`/`restoreState` pro zálohy) | `new SeriesApp({ repo })` |

Je-li nová služba **placená**:

1. doplň ceník do `config/production.json › costs` (a do schématu v `src/production-config.ts`),
2. přiřaď ji ke službě rozpočtu (`llm` / `tts` / `images` v `src/budget/ledger.ts`, nebo přidej novou do
   `BUDGET_SERVICES` a stropů v `src/budget/config.ts` a `config/operations.json`),
3. v `src/app.ts` před voláním zavolej `budget.check(…)` s odhadem (`src/budget/estimate.ts`) a určením
   levnější náhrady, po dokončení `budget.record(…)` se skutečnou cenou,
4. v profilu `test` ji vypni (`paidApis: false` → `applyOperationsOverrides` v `src/config.ts`),
5. přidej test s falešným klientem (vzor: `tests/budget.test.ts`) a `npm run check`.

Podrobnosti k datovým modelům a tokům: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Struktura repozitáře

```
├── config/economy.json       # váhy interakcí, boost, konta, délka kola (JEDINÉ místo pro ekonomiku)
├── config/audio.json         # zvukové studio: pauzy, vypravěč, hudba/SFX, ElevenLabs model a formát
├── config/visual.json        # vizuály a střižna: rozlišení, fps, náhled, kamera, titulky, tabule, OpenAI Images
├── config/publish.json       # publikace: schvalování, pokusy, metadata, kapitoly, klipy, kvalita, YouTube
├── config/production.json    # krok 6: tempo a délka, zdroje hlasů (váhy, stropy), ceník pro report nákladů
├── config/operations.json    # krok 7: rozpočtové stropy, zálohy, kontrola kvality, profily prostředí
├── config/community.json     # krok 8: limity komunitních událostí, hlasování o detailech, nápadů a výzev
├── config/story-library.json # krok 8: katalog nápadů – scény, zvraty, dilemata, nouzová řešení
├── config/distribution.json  # krok 9: platformy, poměry stran, limity textů, hashtagy, sloty, CTA
├── .github/workflows/        # ci.yml (testy, smoke testy) + pipeline.yml (plánovaný run-pipeline)
├── deploy/cron.example       # cron / systemd pro běh na vlastním serveru
├── assets/                   # knihovna obrázků pozadí a postav (chybějící → vestavěná kresba)
├── data/
│   ├── seed/                 # výchozí svět: world, characters, rounds, voters (verzováno)
│   ├── examples/             # ukázkový díl (JSON, Markdown, balíček, report, tempo, klipy) + formáty importu hlasů
│   ├── runtime/              # běhová data prostředí dev – vytvoří se samo, je v .gitignore
│   └── test/, staging/, prod/ # běhová data ostatních prostředí (APP_ENV); uvnitř snapshots/, budget-ledger.json, analytics.json
├── schemas/                  # JSON Schema datových modelů (generuje `npm run schemas`)
├── public/                   # dashboard (HTML + CSS + čisté JS, bez buildu)
├── web/demo/                 # verze pro GitHub Pages: celá aplikace v prohlížeči (shimy node:*)
├── index.html, site/         # sestavená ukázka (npm run build:pages)
├── scripts/                  # export-schemas.ts, build-pages.ts, youtube-auth.ts (OAuth refresh token)
├── src/
│   ├── domain/               # Zod schémata a typy: world, character, voting, episode, community
│   ├── audio/                # zvukové studio: TTS adaptéry, měření, časová osa, manifest, WAV
│   ├── visual/               # vizuální plán, rozložení 16:9 / 9:16 a bezpečné zóny (layout.ts), obrázky, SVG, vrstvy
│   ├── renderer/             # střižna: rozhraní VideoRenderer, FFmpeg render, titulky, kontrola MP4
│   ├── economy/              # konfigurace, kasa (účetní kniha), interakce a jejich limity
│   ├── storage/              # rozhraní Repository + JSON implementace (atomické transakce s journalem)
│   ├── world-state/          # čisté funkce: kasa, milníky, rozhodnutí, kronika
│   ├── voting/               # sčítání, Evaluation Engine (splněno/nouzově), hlasy, closeVotingRound
│   ├── script-generator/     # prompt, Claude generátor, šablonový generátor, sestavení + QA, Markdown
│   ├── pipeline/             # smyčka dílu, audio, video (plán → vrstvy → render), balíček a publikace
│   ├── publisher/            # metadata, kapitoly, klipy, kvalita, náhled, balíček; DryRun + YouTube adaptér
│   ├── automation/           # stav běhu (fáze z faktů), záznamy běhů, run-pipeline, zámek, plánovač
│   ├── pacing/               # kontrola tempa a délky, odhad časů, automatické dělení replik a záběrů
│   ├── clips/                # výběr klipů (humor/zvrat/výzva), popisky, střih 16:9 + 9:16, titulky
│   ├── ingestion/            # VotesIngestionProvider: webhook/soubor/URL + ruční zadání → body a hlasy
│   ├── reporting/            # přehled dílu: náklady, časy kroků, hlasování, milníky
│   ├── budget/               # krok 7: stropy, odhady nákladů, účetní kniha útraty, hlídač (fallback/block)
│   ├── snapshots/            # krok 7: zálohy stavu, rozdíl, návrat (rollback)
│   ├── quality-gate/         # krok 7: kontrola kvality videa a balíčku před dalším stavem
│   ├── community-events/     # krok 8: výzvy, hlasování o detailech, milníky, nápady; podklady a kontrola ve scénáři
│   ├── story-library/        # krok 8: katalog nápadů – načtení, výběr s rotací (cooldown, štítky)
│   ├── analytics/            # krok 8: metriky kol a dílů, ruční zásahy, report
│   ├── distribution/         # krok 9: publikační kalendář – výstupy × platformy, stavy, sloty, texty a CTA
│   ├── server/               # HTTP API + statický dashboard (node:http, bez frameworku)
│   ├── cli/                  # příkazová řádka
│   ├── app.ts                # fasáda / composition root (server i CLI používají jen ji)
│   ├── environment.ts        # krok 7: profily dev/test/staging/prod, značka .environment.json
│   ├── operations-config.ts  # krok 7: schéma config/operations.json
│   └── config.ts             # konfigurace z proměnných prostředí
├── tests/                    # Vitest – vyhodnocení, ekonomika, hlasování, úložiště, generátor, audio, video, publikace,
│                             #          smyčka, tempo, klipy, import hlasů, report, rozpočet, zálohy, kontrola kvality, prostředí,
│                             #          komunitní události, katalog nápadů, analytika, rozložení 16:9/9:16, režimy dílů, kalendář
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
| POST | `/api/rounds/:id/close` | `closeVotingRound` + vygeneruje díl + otevře další kolo `{format?}` |
| POST | `/api/rounds/:id/simulate` | Vývoj: náhodné hlasy `{count}` |
| POST | `/api/episodes/generate` | Totéž pro aktivní kolo `{roundId?, format?: full_episode\|daily_short}` (tlačítko „Uzavřít kolo a vygenerovat další díl“) |
| GET | `/api/episodes`, `/api/episodes/:id` | Díly (JSON) |
| GET | `/api/episodes/:id/markdown` | Scénář jako Markdown |
| POST | `/api/episodes/:id/audio` | Zvukové studio: namluví díl, změří stopáž, zapíše časovou osu |
| GET | `/api/episodes/:id/voiceover.docx` | Word scénář k namluvení (vlastní hlas) |
| GET / POST | `/api/episodes/:id/recording` | Stav nahrávky / nahrání (tělo = soubor, `?filename=&minPause=`): rozstřihá a sestaví audio |
| POST | `/api/episodes/:id/recording/realign` | Přestřihne uloženou nahrávku s jinou nejkratší pauzou (`?minPause=`) |
| GET | `/api/episodes/:id/audio-manifest` | `audio-manifest.json` dílu |
| GET | `/api/episodes/:id/visual-plan` | Vizuální plán dílu (segmenty, postavy, kamera, tabule, titulky; `?format=9:16` varianta) |
| POST | `/api/episodes/:id/video` | Vizuály + render `{preview?: boolean, seconds?, from?, format?: "16:9"\|"9:16"}` → `episode.mp4` / `preview.mp4` (druhý poměr = varianta `episode-9x16.mp4`) |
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
| GET | `/api/episodes/:id/pacing` | Kontrola tempa a délky (`?cached=1` = poslední uložený report) |
| POST | `/api/episodes/:id/pacing/fix` | Automatické dělení dlouhých replik a záběrů |
| GET | `/api/episodes/:id/clips` | `{manifest, plan}` – vyříznuté klipy a aktuální výběr |
| POST | `/api/episodes/:id/clips` | Vyřízne klipy z `episode.mp4` `{force?}` |
| GET | `/api/episodes/:id/report` | Přehled dílu (JSON; `?format=md` Markdown) · POST = uložit `report.json` + `.md` |
| GET | `/api/rounds/:id/ingest` | Externí zdroje a jejich součty v kole |
| POST | `/api/rounds/:id/ingest` | Ruční zadání `{source, votes?: {A: 30}, interactions?: {like: 120}, mode?: cumulative\|delta, note?, by?}` |
| POST | `/api/ingest/webhook` | Dávka / události / export (`X-Ingest-Token` nebo `Authorization: Bearer`; `?source=&round=`) |
| GET | `/api/voters/:id` | Konto fanouška |
| GET | `/api/budget` | Rozpočet: útrata dnes a za díly, stropy, poslední rozhodnutí hlídače |
| GET | `/api/snapshots` | Seznam záloh · POST = ruční záloha `{note?}` |
| GET | `/api/snapshots/:id/diff` | Co by návrat změnil (díly, kola, kasa, hlasy) |
| POST | `/api/snapshots/:id/rollback` | Návrat na zálohu `{force?}` (předtím pojistná záloha) |
| GET | `/api/episodes/:id/quality-gate` | Uložený výsledek kontroly kvality · POST = zkontrolovat znovu |
| GET | `/api/community` | Komunitní události + `next` (co půjde do příštího dílu) · POST = nová událost `{kind, title, description?, priority?, source?, poll?, challenge?, trigger?}` |
| GET | `/api/community/:id` | Událost (ID, číslo `5` nebo jednoznačný začátek) |
| POST | `/api/community/:id/approve`, `/reject` | Moderace `{by?, note?}` |
| POST | `/api/community/:id/vote` | Hlas v hlasování o detailu `{voterId, optionId}` (jeden na fanouška) |
| POST | `/api/community/:id/suggest` | Návrh diváka do hlasování `{by, label}` |
| POST | `/api/community/:id/close` | Uzavře hlasování `{force?}` |
| GET | `/api/library` | Náhled výběru z katalogu nápadů pro příští díl |
| GET | `/api/analytics` | Analytika kol, dílů a zásahů (JSON; `?format=md` Markdown) |
| GET | `/api/formats` | Režimy dílů (délky, poměr stran) a formát příštího dílu |
| GET | `/api/distribution` | Publikační kalendář `?episode=&platform=&status=` (JSON; `?format=md` Markdown) |
| POST | `/api/distribution/plan/:episodeId` | Připraví výstupy a texty dílu pro všechny povolené platformy |
| POST | `/api/distribution/:id/schedule` | Naplánuje výstup `{at?, platform?}` (id záznamu `ep-003:tiktok:teaser`, nebo id dílu = všechny připravené) |
| POST | `/api/distribution/:id/publish` | Zveřejněno `{url?, note?}` (v `DRY_RUN` jen záznam) |
| POST | `/api/distribution/:id/skip`, `/unschedule` | Vynechat `{note?}` / vrátit mezi připravené |
| POST | `/api/reset` | Vývoj: obnoví data ze seedu (předtím záloha; v `prod` jen `{force: true}`) |

Chyby vrací `{"error": {"code", "message"}}` s odpovídajícím HTTP statusem (400/404/409/422/502/503 – např. `renderer_unavailable`, když chybí FFmpeg, `budget_exceeded`, `quality_gate_failed`,
`environment_mismatch`).

> MVP nemá autentizaci – `voterId` je jen přezdívka. Před veřejným nasazením je potřeba přihlášení
> fanoušků, rate-limiting a vypnutí vývojových endpointů (`/simulate`, `/reset`).

## Vývoj

```bash
npm run check                         # typecheck (server + web demo) + všechny testy
npm test                              # jen testy (Vitest, každý test ve vlastní dočasné složce)
npx vitest run tests/budget.test.ts   # jeden soubor testů
REQUIRE_FFMPEG=1 npm test             # bez FFmpeg testy renderu selžou místo přeskočení (jako v CI)
npm run test:watch                    # testy při každé změně
npm run schemas                       # přegeneruje JSON Schema v /schemas po změně modelů
npm run build:pages                   # přegeneruje ukázku pro GitHub Pages (CI hlídá, že je aktuální)
APP_ENV=test npm run cli -- close     # ruční zkouška bez placených API a mimo ostrá data
APP_ENV=staging npm start             # generálka s ostrými API, ale vlastními daty a bez živé publikace
```

CI (`.github/workflows/ci.yml`) spouští typecheck, testy, kontrolu ukázky a smoke testy všech kroků
(včetně rozpočtu, záloh a návratu, kontroly kvality, oddělení prostředí a komunitních událostí → scénář). Plánovaný běh
(`pipeline.yml`) jede jako `APP_ENV=prod` a do Summary vypíše stav pipeline, rozpočet a zálohy.

> **Upgrade z kroku 1 nebo 2:** běhová data se starou verzí schématu se při startu automaticky zazálohují do
> `data/runtime.backup-v<verze>-<čas>/` a naplní znovu ze seedu. Krok 3 zvedl verzi na 3 (hlasové profily, vypravěč),
> krok 4 na 4 (vizuály lokací, výrazy postav, `episode.video`). Proměnné `STARTING_POINTS`,
> `PARTICIPATION_REWARD`, `WIN_BONUS` nahradil `config/economy.json`.
>
> **Krok 7:** zálohu (`snapshots/`), účetní knihu útraty a značku prostředí automatická záloha při změně schématu
> ani `reset` nemažou. Výchozí složka dat je teď podle `APP_ENV` (dev = `data/runtime` jako dřív).
>
> **Krok 8:** `world.community` má výchozí prázdnou hodnotu – stará běhová data fungují beze změny (ukázkové
> události ze seedu se objeví po `reset`). `analytics.json` reset ani záloha při změně schématu nemažou.
>
> **Krok 9:** díly bez `format` jsou hlavní díly (16:9), stará videa bez `aspect` taky – vše funguje beze změny.
> `distribution.json` patří k datům světa (reset ho smaže, kalendář se znovu naplní z `distribution plan`).

## Další kroky (roadmapa)

1. ~~**Audio**~~ – hotovo v kroku 3; dál: knihovna SFX a hudby podle značek v `audio-manifest.json`.
2. ~~**Obraz a render**~~ – hotovo v kroku 4; dál: vlastní asset pack (nebo vygenerovat přes OpenAI), pohyb úst podle hlasitosti, animované přechody.
3. ~~**Publikace a automatizace**~~ – hotovo v kroku 5; dál: TikTok/Instagram adaptér, zveřejnění klipů jako Shorts, plánované zveřejnění (`publishAt`).
4. ~~**Kvalita, klipy, reálné hlasy**~~ – hotovo v kroku 6; dál: konektory přímo na API sítí (YouTube Analytics, Instagram Graph) jako další `VotesIngestionProvider`, hlasy z komentářů, A/B test hooků klipů.
5. ~~**Provoz a odolnost**~~ – hotovo v kroku 7; dál: upozornění (e-mail/Slack) při `budget_exceeded` a `quality_gate_failed`, záloha do úložiště mimo server (S3).
6. **Úložiště** – nová implementace `Repository` (SQLite/Postgres) místo JSON souborů.
7. ~~**Komunitní smyčka a analytika**~~ – hotovo v kroku 8; dál: přihlášení fanoušků, hlasování o detailech přímo
   z komentářů (import do `poll`), automatický návrh cen voleb podle analytiky, metriky sledovanosti z YouTube Analytics.

8. ~~**Vícekanálová distribuce**~~ – hotovo v kroku 9; dál: adaptéry pro přímé nahrávání na TikTok / Instagram
   (Graph API) a YouTube Shorts podle kalendáře, plánované zveřejnění (`publishAt`) přímo z `scheduled` slotů,
   A/B test háčků a časů podle analytiky.

Podrobnosti o datových modelech a o tom, kam co doplnit: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
