# HC Offside – interaktivní animovaný seriál s hlasováním komunity

MVP jádro pro seriál, jehož děj řídí fanoušci. Obsahuje **stav světa a klubové kasy**, **postavy**,
**hlasování s body**, **generátor strukturovaného scénáře** (Claude API + offline šablona) a jednoduchý
**webový dashboard** i **CLI**. Moduly pro hlas (TTS), obraz, render videa a publikaci jsou připravené
jako rozhraní se stuby – v dalších krocích se jen doplní implementace.

```
hlasování komunity ──► vyhodnocení kola ──► efekty na svět a kasu ──► scénář dalšího dílu
        ▲                                                                   │
        └──────────── nové hlasování (cliffhanger z konce dílu) ◄──────────┘
                                                                            │
                                   (další kroky) audio ─► obraz ─► render ─► publikace
```

> Ukázková data popisují fiktivní amatérský hokejový klub „HC Offside“. Celý svět (postavy, lokace,
> milníky, první hlasování) je v `data/seed/*.json` – přepiš ho a máš jiný seriál.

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
npm run cli -- simulate 20         # 20 náhodných hlasů fiktivních fanoušků
npm run cli -- generate            # uzavře kolo, napíše díl, otevře nové hlasování
npm run cli -- show                # vypíše poslední scénář jako Markdown
npm run cli -- produce             # postprodukční stuby → manifesty v data/runtime/output/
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

Ostatní proměnné (port, cesty k datům, ekonomika, poskytovatelé) jsou popsané v [`.env.example`](.env.example).

## Struktura repozitáře

```
├── data/
│   ├── seed/                 # výchozí svět: world, characters, rounds, voters (verzováno)
│   ├── examples/             # ukázkový vygenerovaný díl (JSON + Markdown)
│   └── runtime/              # běhová data – vytvoří se samo, je v .gitignore
├── schemas/                  # JSON Schema datových modelů (generuje `npm run schemas`)
├── public/                   # dashboard (HTML + CSS + čisté JS, bez buildu)
├── scripts/export-schemas.ts
├── src/
│   ├── domain/               # Zod schémata a typy: world, character, voting, episode
│   ├── storage/              # rozhraní Repository + JSON implementace (atomické zápisy)
│   ├── world-state/          # čisté funkce: kasa, milníky, rozhodnutí, kronika
│   ├── voting/               # sčítání, vyhodnocení (kvórum, remízy), hlasování s body
│   ├── script-generator/     # prompt, Claude generátor, šablonový generátor, sestavení + QA, Markdown
│   ├── pipeline/             # smyčka dílu + postprodukce (audio → obraz → render → publikace)
│   ├── integrations/         # rozhraní + stuby: audio/, visual/, renderer/, publisher/
│   ├── server/               # HTTP API + statický dashboard (node:http, bez frameworku)
│   ├── cli/                  # příkazová řádka
│   ├── app.ts                # fasáda / composition root (server i CLI používají jen ji)
│   └── config.ts             # konfigurace z proměnných prostředí
├── tests/                    # node:test – hlasování, svět, generátor, celá smyčka
└── docs/ARCHITECTURE.md      # datové modely, tok dat, jak rozšiřovat
```

## Pravidla hry (výchozí ekonomika)

- Každý fanoušek má **konto bodů** (nový začíná s `STARTING_POINTS` = 10).
- V každém kole má **1 hlas zdarma** (váha 1) a může ho **posílit** až o `maxBoostPerVote` bodů
  (váha = 1 + boost). Použité body tečou do **klubové kasy**.
- Po uzavření kola dostane každý hlasující `PARTICIPATION_REWARD` bodů, vítězná strana navíc `WIN_BONUS`.
- Vítězná možnost má **efekty** – změnu kasy a příznaky světa (`ivan_v_klubu: false` …).
- **Kvórum**: když součet vah nedosáhne `quorumWeight`, použije se **nouzové řešení** (`fallbackOptionId`).
- **Remíza**: pravidlo `fallback` (nouzová možnost, je-li mezi remizujícími) nebo `seeded-random`
  (deterministický los podle ID kola – výsledek je reprodukovatelný).
- Když kasa dosáhne prahu **milníku**, milník se odemkne a nastaví příznak (např. `nove_dresy`).

## HTTP API

| Metoda | Cesta | Popis |
|---|---|---|
| GET | `/api/state` | Kompletní přehled (svět, postavy, aktivní kolo s průběžným sčítáním, díly, fanoušci) |
| GET | `/api/characters` | Postavy |
| GET | `/api/rounds`, `/api/rounds/:id` | Hlasovací kola |
| POST | `/api/rounds` | Otevře vlastní kolo `{question, context, options:[{id,label,description,effects?}], rules?}` |
| POST | `/api/rounds/:id/votes` | Hlas `{voterId, optionId, boost?}` |
| POST | `/api/rounds/:id/close` | Uzavře a vyhodnotí kolo |
| POST | `/api/rounds/:id/simulate` | Vývoj: náhodné hlasy `{count}` |
| POST | `/api/episodes/generate` | Vygeneruje další díl `{roundId?}` |
| GET | `/api/episodes`, `/api/episodes/:id` | Díly (JSON) |
| GET | `/api/episodes/:id/markdown` | Scénář jako Markdown |
| POST | `/api/episodes/:id/produce` | Spustí postprodukční pipeline (zatím stuby) |
| GET | `/api/voters/:id` | Konto fanouška |
| POST | `/api/reset` | Vývoj: obnoví data ze seedu |

Chyby vrací `{"error": {"code", "message"}}` s odpovídajícím HTTP statusem (400/404/409/502).

> MVP nemá autentizaci – `voterId` je jen přezdívka. Před veřejným nasazením je potřeba přihlášení
> fanoušků, rate-limiting a vypnutí vývojových endpointů (`/simulate`, `/reset`).

## Vývoj

```bash
npm run check       # typecheck + testy
npm test            # jen testy (node:test přes tsx)
npm run schemas     # přegeneruje JSON Schema v /schemas po změně modelů
```

## Další kroky (roadmapa)

1. **Audio** – implementace `AudioProvider` (např. ElevenLabs) z `audio-cues.json`; hlasy postav v `characters[].voice`.
2. **Obraz** – `VisualProvider` (generování obrázků/klipů) z `visual-prompts.json`; reference v `characters[].visual`.
3. **Render** – `Renderer` (FFmpeg / Remotion) z `timeline.json`.
4. **Publikace** – `Publisher` (YouTube / TikTok / web) z `publish.json` + automatické otevření hlasování.
5. **Úložiště** – nová implementace `Repository` (SQLite/Postgres) místo JSON souborů.
6. **Komunita** – přihlášení fanoušků, časově omezená kola (`closesAt` + plánovač), hlasování z komentářů.

Podrobnosti o datových modelech a o tom, kam co doplnit: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
