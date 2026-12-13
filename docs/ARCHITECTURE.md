# Architektura a datové modely

## Principy

- **Doména odděleně od infrastruktury.** `domain/` obsahuje jen schémata (Zod) a typy. Logika ve
  `world-state/` a `voting/tally.ts` jsou čisté funkce; služby pracují přes rozhraní `Repository`.
- **Jedno místo pravdy o datech.** Zod schémata validují vše, co se čte z disku i co přichází z API
  a z LLM. Z nich se generují JSON Schema (`/schemas`) i typy TypeScriptu.
- **Zaměnitelné části.** Úložiště (`Repository`), generátor scénářů (`ScriptGenerator`) i každá
  postprodukční fáze (`TTSProvider`, `VisualProvider`, `Renderer`, `Publisher`) jsou rozhraní.
- **Fasáda `SeriesApp`** skládá závislosti a serializuje zápisy zámkem (`Mutex`), takže souběžné
  hlasy z webu se neztratí. Server i CLI používají jen ji.

## Tok jednoho kola a dílu

```
POST /api/rounds/:id/votes          voting-service › castVote
POST /api/rounds/:id/interactions   economy/contributions › recordInteraction
  validace (Zod) → kolo otevřené a před termínem → limity / duplicity (userId, sessionId, requestId)
  → Contribution do kola → economy/treasury › postToTreasury (účetní kniha) → prahové milníky
  → jeden repo.commit(world, voters, rounds)

POST /api/episodes/generate | /api/rounds/:id/close | plánovač serveru (AUTO_CLOSE_CHECK_SEC) | cli tick
  └─ pipeline/episode-pipeline.ts › closeRoundAndGenerateEpisode
       └─ voting-service › closeVotingRound(ctx, roundId, { planNext })
            a) voting/evaluation › evaluateRound (čistá funkce)
                 tally + body kola podle typu → determineWinner (většina / kvórum / remíza)
                 → kasa ≥ cena ? funded : fallback (cena nouzového řešení, max. zůstatek)
            b) world-state › applyEvaluation – zaúčtuje cenu a efekt, příznaky, milníky, historie
            c) odměny fanouškům (účast + bonus vítězům)
            d) planNext(evaluation, svět po rozhodnutí) → script-generator › generateEpisodeScript
                 Claude | šablona → EpisodeDraft → assembleEpisode → EpisodeScript
               world-state › completeEpisode
            e) voting-service › buildRound(episode.nextVote) → nové otevřené kolo
            f) JEDEN repo.commit(world, voters, [uzavřené kolo, nové kolo], episode)
POST /api/episodes/:id/produce
  └─ pipeline/production-pipeline.ts › audio → visual → render → publish (stuby → manifesty)
```

### Atomické ukládání (`storage/json-file-repository.ts`)

`commit(changeSet)` nejdřív zvaliduje **všechny** měněné soubory (chyba = nic se nezapíše), pak zapíše
journal `.transaction.json` (fsync), každý soubor přes `*.tmp` + `rename` (fsync) a nakonec journal smaže.
Když proces spadne uprostřed, `init()` při dalším startu journal dokončí; nedopsaný journal zahodí.
Nesouhlasí-li `schemaVersion` běhových dat, adresář se zazálohuje a naplní ze seedu.

## Zvukové studio (`src/audio`)

```
POST /api/episodes/:id/audio | cli audio
  └─ pipeline/audio-pipeline.ts › generateEpisodeAudio   (syntéza MIMO zámek, uložení pod zámkem)
       └─ audio/studio.ts › renderEpisodeAudio
            1. collectJobs – úvod vypravěče, repliky v pořadí scénáře (bez scénických poznámek), výzva
               VoiceRegistry: characters[].voice, world.series.narrator
            2. provider.checkVoice – chybějící voiceId se ohlásí PŘED prvním placeným voláním
            3. TTSProvider.synthesize (pool `concurrency`, cache .tts-cache/<sha>.wav) → WAV
               ├─ ElevenLabsProvider: POST /v1/text-to-speech/{voiceId}?output_format=wav_24000, retry 429/5xx
               └─ MockTTSProvider:    tichý WAV, délka = znaky / (charsPerSecond × speed) + 0,25 s
            4. measureAudioFile – délka každého ULOŽENÉHO klipu (WAV hlavička; jinak ffprobe)
            5. timeline.ts › buildTimeline – čistá funkce, počítá ve vzorcích (žádný drift zaokrouhlení)
            6. scene-NNN.wav + episode-dialogue.wav – klipy položené na osu, délka ověřena měřením
            7. sound-design.ts › planCues – soundNotes → SFX (one-shot/ambience) a hudba (ducking)
            8. audio-manifest.json + scénář s časy + episode.audio
```

Pravidla osy: záběr s dialogem = lead-in + repliky + pauzy mezi nimi + tail (min. `minShotSec`;
s `respectScriptedShotDuration` aspoň délka ze scénáře), záběr bez dialogu = `durationSec` ze scénáře,
scény na sebe navazují bez mezer. Sekundy ve scénáři jsou zaokrouhlené na ms, osa samotná je přesná na vzorek.

Postprodukce (`produceEpisode`) bere audio ze studia a do rendereru předává `audio-manifest.json`;
stub renderer z něj skládá `timeline.json` (přesné začátky záběrů a replik).

## Datové modely

Kompletní definice: `src/domain/*.ts`, JSON Schema: `schemas/*.schema.json`.

### Stav světa a kasy — `WorldState` (`data/seed/world.json`)

| Pole | Význam |
|---|---|
| `series` | „bible“ seriálu: název, logline, tón, publikum, jazyk, cílová délka dílu |
| `schemaVersion` | verze datového modelu (2) |
| `treasury.balance`, `totalRaised`, `totalSpent`, `currency` | klubová kasa |
| `treasury.ledger[]` | účetní kniha: `{at, kind: contribution\|boost\|cost\|effect\|adjustment, delta, balanceAfter, reason, episode, refId}` |
| `milestones[]` | `{id, title, threshold \| null, reached, reachedAtEpisode, unlockFlag, unlockedBy}` |
| `currentEpisode` | číslo posledního hotového dílu |
| `locations[]` | `{id, name, description, visualNotes}` |
| `flags` | trvalé příznaky světa (`string \| number \| boolean`) |
| `decisionHistory[]` | `{episode, roundId, question, winningOptionId, winningLabel, method, outcome: funded\|fallback, appliedLabel, cost, spent, totalWeight, decidedAt}` |
| `storyLog[]` | kronika dílů `{episode, title, summary}` – kontext pro další scénáře |
| `activeRoundId` | ID otevřeného hlasování |

### Postava — `Character` (`data/seed/characters.json`)

`id` (slug), `name`, `nickname`, `role`, `description`, `personality[]`, `catchphrases[]`,
`constraints[]` (závazná pravidla pro scenáristu), `canSpeak` (false = jen pantomima – hlídá to
i `assembleEpisode`), `status` (`active`/`absent`/`retired`), `relationships[]`,
**`voice`** (Voice Registry) `{voiceId, description, language, speed 0.7–1.2, stability, similarityBoost, styleExaggeration, deliveryNotes}`
a **`visual`** `{provider, referenceImages[], palette[], styleNotes}` – zástupná pole pro generování obrazu.
Vypravěč: `world.series.narrator {name, voice}`.

### Hlasovací kolo — `VotingRound` (`data/seed/rounds.json`)

| Pole | Význam |
|---|---|
| `forEpisode`, `question`, `context` | o čem a pro který díl se hlasuje |
| `options[]` | 2–4 možnosti `{id: A–D, label, description, cost, effects: {treasuryDelta, setFlags, unlockMilestoneIds}, fallback: {label, description, cost, effects}}` |
| `votes[]` | `{voterId, sessionId, optionId, boost, weight = 1 + boost, castAt}` |
| `contributions[]` | body kola `{id, type: vote\|boost\|like\|comment\|share\|follow, userId, sessionId, points, at, requestId, note}` |
| `rules` | `{quorumWeight, tieBreak: default \| seeded-random, defaultOptionId, maxBoostPerVote}` |
| `openedAt`, `closesAt` | začátek a termín kola |
| `status` | `open` → `closed` (vyhodnoceno, díl vznikl ve stejné transakci) |
| `result` | `RoundEvaluation`: `{winnerOptionId, method: majority\|tie_break\|quorum_default, tally[], roundPoints, pointsByType, outcome: funded\|fallback, cost, balanceBefore, shortfall, spent, balanceAfter, applied, unlockedMilestoneIds, note}` |
| `episodeId`, `nextRoundId` | díl, který z kola vznikl, a navazující kolo |

Fanoušci (`voters.json`): `{id, displayName, points, votesCast, joinedAt, followedAt}`.

Ekonomika (`config/economy.json`, schéma `schemas/economy-config.schema.json`):
`interactions.{typ}: {label, points, limit: {scope: round|lifetime, max}}`, `boost`, `wallet`, `round`.

### Scénář dílu — `EpisodeScript` (`data/runtime/episodes/ep-XXX.json`)

```
EpisodeScript
├─ id, episodeNumber, title, logline, synopsis
├─ basedOn {roundId, question, winningOptionId, winningLabel, resolutionMethod,
│          outcome, appliedLabel, appliedDescription}   ← co se skutečně stalo
├─ generatedBy {mode: claude|template, model, generatedAt, note, usage}
├─ cast[], estimatedDurationSec
├─ scenes[]
│   └─ {sceneNumber, locationId, timeOfDay, summary,
│       startTimeSeconds, durationSeconds, audioFilePath   ← doplní zvukové studio
│       shots[]: {shotNumber, shotType, durationSec, startTimeSeconds, endTimeSeconds,
│                 characters[]        ← postavy v záběru
│                 action              ← akce / pohyb
│                 emotions[]          ← {characterId, emotion}
│                 dialogue[]          ← {characterId, text, emotion, delivery,
│                                         audioFilePath, startTimeSeconds, durationSeconds}
│                 soundNotes          ← hudba, ruchy, atmosféra
│                 visualNotes}}       ← kompozice, kamera, světlo, pózy
├─ continuityNotes[], worldFlags{}
├─ nextVote {question, context, options[]}  → z toho se otevře další kolo
├─ nextRoundId
├─ qa {warnings[]}                         ← co opravilo assembleEpisode
├─ production {status, steps[]}            ← výsledky postprodukčních fází
└─ audio {provider, silent, totalDurationSeconds, targetDurationSeconds, lines, narration[], manifestPath, …} | null
```

LLM (i šablona) vrací jednodušší **`EpisodeDraft`** (`script-generator/draft-schema.ts`): bez ID,
číslování a metadat; ID postav a lokací jsou v JSON schématu enumy. Finální `EpisodeScript` z něj
sestaví `assembleEpisode`, která navíc:

- převede repliky němých postav na akci,
- doplní mluvčí do záběru, ohlídá délky záběrů (1–60 s),
- ohlídá ceny a dopady dalšího hlasování (cena 0–400, příjem −100…+200, nouzové řešení ≤ cena,
  jen existující milníky), zajistí 2–4 možnosti,
- znormalizuje klíče příznaků (`„Nový Brankář!“` → `novy_brankar`).

## Jak rozšiřovat

**Další TTS služba:** třída implementující `TTSProvider` (`src/audio/tts-provider.ts`) – vrací WAV
pro jednu repliku – a volba v `createTTSProvider` (`src/audio/index.ts`).

**Nový poskytovatel obrazu/renderu/publikace:**
1. třída implementující `VisualProvider` / `Renderer` / `Publisher` z `src/integrations/types.ts`,
2. zaregistrovat v `src/integrations/index.ts`,
3. vybrat proměnnou prostředí (`VISUAL_PROVIDER`, `RENDERER`, `PUBLISHER`).

**Jiné úložiště:** implementuj `Repository` (`src/storage/repository.ts`) a předej ho do
`new SeriesApp({ repo })`.

**Jiný model / prompt:** `CLAUDE_MODEL`, `CLAUDE_EFFORT`; text promptu je v
`src/script-generator/prompt.ts` (stabilní část v system promptu s `cache_control` – při sérii
generování se cachuje).

**Změna datového modelu:** uprav schéma v `src/domain/`, seed data a spusť `npm run schemas` a `npm run check`.
