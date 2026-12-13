# HC Offside – interaktivní animovaný seriál s hlasováním komunity

MVP jádro pro seriál, jehož děj řídí fanoušci. Obsahuje **stav světa a klubové kasy**, **postavy**,
**hlasování a bodovou ekonomiku** (hlasy, lajky, komentáře, sdílení, sledující plní kasu; volby mají cenu
a nouzové řešení), **automatické uzavírání kol**, **zvukové studio** (TTS přes ElevenLabs nebo offline mock,
změřená stopáž, časová osa a audio manifest pro render), **generátor strukturovaného scénáře** (Claude API + offline šablona) a jednoduchý
**webový dashboard** i **CLI**. Moduly pro hlas (TTS), obraz, render videa a publikaci jsou připravené
jako rozhraní se stuby – v dalších krocích se jen doplní implementace.

```
hlasy + interakce ──► closeVotingRound: vítěz → kasa stačí? ──► splněno / nouzové řešení ──► scénář dílu
        ▲                                                                   │
        └──────────── nové hlasování (cliffhanger z konce dílu) ◄──────────┘
                                                                            │
                         zvukové studio: repliky → WAV → stopáž → časová osa ─► (další kroky) obraz ─► render ─► publikace
```

> Ukázková data popisují fiktivní amatérský hokejový klub „HC Offside“. Celý svět (postavy, lokace,
> milníky, první hlasování) je v `data/seed/*.json` – přepiš ho a máš jiný seriál.

## Živá ukázka

**https://ggbosky.github.io/hcoffsideapp/** – dashboard i celá aplikace běží přímo v prohlížeči (bez serveru):
hlasování, kasa, uzavření kola, generování dílu i zvukové studio. Data se ukládají jen v tvém prohlížeči (IndexedDB).
Ukázka používá offline šablonový generátor a tiché mock audio; Claude, ElevenLabs a render videa běží v lokální aplikaci.

Po změně kódu ukázku přegeneruj a commitni (CI hlídá, že je aktuální):

```bash
npm run build:pages   # → index.html, site/, .nojekyll
```

## Rychlý start

Požadavky: **Node.js 22+**.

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
npm run cli -- show                # vypíše poslední scénář jako Markdown
npm run cli -- produce             # postprodukce (audio, pak stuby obrazu/renderu/publikace) → data/runtime/output/episodes/
npm run cli -- reset               # vrátí data do výchozího stavu ze seed souborů
```

Ukázku výstupu najdeš v [`data/examples/ep-002.example.md`](data/examples/ep-002.example.md)
(a jako JSON v `ep-002.example.json`).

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

## Struktura repozitáře

```
├── config/economy.json       # váhy interakcí, boost, konta, délka kola (JEDINÉ místo pro ekonomiku)
├── config/audio.json         # zvukové studio: pauzy, vypravěč, hudba/SFX, ElevenLabs model a formát
├── data/
│   ├── seed/                 # výchozí svět: world, characters, rounds, voters (verzováno)
│   ├── examples/             # ukázkový vygenerovaný díl (JSON + Markdown)
│   └── runtime/              # běhová data – vytvoří se samo, je v .gitignore
├── schemas/                  # JSON Schema datových modelů (generuje `npm run schemas`)
├── public/                   # dashboard (HTML + CSS + čisté JS, bez buildu)
├── scripts/export-schemas.ts
├── src/
│   ├── domain/               # Zod schémata a typy: world, character, voting, episode
│   ├── audio/                # zvukové studio: TTS adaptéry, měření, časová osa, manifest, WAV
│   ├── economy/              # konfigurace, kasa (účetní kniha), interakce a jejich limity
│   ├── storage/              # rozhraní Repository + JSON implementace (atomické transakce s journalem)
│   ├── world-state/          # čisté funkce: kasa, milníky, rozhodnutí, kronika
│   ├── voting/               # sčítání, Evaluation Engine (splněno/nouzově), hlasy, closeVotingRound
│   ├── script-generator/     # prompt, Claude generátor, šablonový generátor, sestavení + QA, Markdown
│   ├── pipeline/             # smyčka dílu + postprodukce (audio → obraz → render → publikace)
│   ├── integrations/         # rozhraní + stuby: visual/, renderer/, publisher/
│   ├── server/               # HTTP API + statický dashboard (node:http, bez frameworku)
│   ├── cli/                  # příkazová řádka
│   ├── app.ts                # fasáda / composition root (server i CLI používají jen ji)
│   └── config.ts             # konfigurace z proměnných prostředí
├── tests/                    # Vitest – vyhodnocení, ekonomika, hlasování, úložiště, generátor, smyčka
└── docs/ARCHITECTURE.md      # datové modely, tok dat, jak rozšiřovat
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
| GET | `/media/<cesta>` | Vygenerované WAV/JSON z `OUTPUT_DIR` (přehrávač v dashboardu) |
| POST | `/api/episodes/:id/produce` | Postprodukce (chybí-li audio, nejdřív ho vygeneruje; obraz/render/publikace jsou stuby) |
| GET | `/api/voters/:id` | Konto fanouška |
| POST | `/api/reset` | Vývoj: obnoví data ze seedu |

Chyby vrací `{"error": {"code", "message"}}` s odpovídajícím HTTP statusem (400/404/409/502).

> MVP nemá autentizaci – `voterId` je jen přezdívka. Před veřejným nasazením je potřeba přihlášení
> fanoušků, rate-limiting a vypnutí vývojových endpointů (`/simulate`, `/reset`).

## Vývoj

```bash
npm run check       # typecheck + testy
npm test            # jen testy (Vitest)
npm run schemas     # přegeneruje JSON Schema v /schemas po změně modelů
```

> **Upgrade z kroku 1 nebo 2:** běhová data se starou verzí schématu se při startu automaticky zazálohují do
> `data/runtime.backup-v<verze>-<čas>/` a naplní znovu ze seedu. Krok 3 zvedl verzi na 3 (hlasové profily, vypravěč). Proměnné `STARTING_POINTS`,
> `PARTICIPATION_REWARD`, `WIN_BONUS` nahradil `config/economy.json`.

## Další kroky (roadmapa)

1. ~~**Audio**~~ – hotovo v kroku 3; dál: knihovna SFX a hudby podle značek v `audio-manifest.json`.
2. **Obraz** – `VisualProvider` (generování obrázků/klipů) z `visual-prompts.json`; reference v `characters[].visual`.
3. **Render** – `Renderer` (FFmpeg / Remotion) z `timeline.json`.
4. **Publikace** – `Publisher` (YouTube / TikTok / web) z `publish.json` + automatické otevření hlasování.
5. **Úložiště** – nová implementace `Repository` (SQLite/Postgres) místo JSON souborů.
6. **Komunita** – přihlášení fanoušků, časově omezená kola (`closesAt` + plánovač), hlasování z komentářů.

Podrobnosti o datových modelech a o tom, kam co doplnit: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
