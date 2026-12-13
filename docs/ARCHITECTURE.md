# Architektura a datové modely

## Principy

- **Doména odděleně od infrastruktury.** `domain/` obsahuje jen schémata (Zod) a typy. Logika ve
  `world-state/` a `voting/tally.ts` jsou čisté funkce; služby pracují přes rozhraní `Repository`.
- **Jedno místo pravdy o datech.** Zod schémata validují vše, co se čte z disku i co přichází z API
  a z LLM. Z nich se generují JSON Schema (`/schemas`) i typy TypeScriptu.
- **Zaměnitelné části.** Úložiště (`Repository`), generátor scénářů (`ScriptGenerator`) i každá
  postprodukční fáze (`AudioProvider`, `VisualProvider`, `Renderer`, `Publisher`) jsou rozhraní.
- **Fasáda `SeriesApp`** skládá závislosti a serializuje zápisy zámkem (`Mutex`), takže souběžné
  hlasy z webu se neztratí. Server i CLI používají jen ji.

## Tok jednoho dílu

```
POST /api/episodes/generate
  └─ pipeline/episode-pipeline.ts › generateNextEpisode
       1. najde zdrojové kolo (explicitní → aktivní → poslední uzavřené)
       2. je-li otevřené: voting › closeRound
            resolveRound (kvórum, remíza) → odměny fanouškům → applyDecision (kasa, příznaky,
            historie) → updateMilestones
       3. script-generator › generateEpisodeScript
            ClaudeScriptGenerator | TemplateScriptGenerator → EpisodeDraft
            (při chybě záložní šablona) → assembleEpisode (číslování, QA opravy) → EpisodeScript
       4. world-state › completeEpisode (čítač dílů, kronika, příznaky z dílu)
       5. kolo → status "consumed"; voting › openRound z episode.nextVote
POST /api/episodes/:id/produce
  └─ pipeline/production-pipeline.ts › audio → visual → render → publish (stuby → manifesty)
```

## Datové modely

Kompletní definice: `src/domain/*.ts`, JSON Schema: `schemas/*.schema.json`.

### Stav světa a kasy — `WorldState` (`data/seed/world.json`)

| Pole | Význam |
|---|---|
| `series` | „bible“ seriálu: název, logline, tón, publikum, jazyk, cílová délka dílu |
| `treasury.balance`, `currency` | klubová kasa a název měny |
| `treasury.ledger[]` | účetní kniha: `{at, delta, balanceAfter, reason, episode, refId}` |
| `milestones[]` | `{id, title, threshold, reached, reachedAtEpisode, unlockFlag}` |
| `currentEpisode` | číslo posledního hotového dílu |
| `locations[]` | `{id, name, description, visualNotes}` |
| `flags` | trvalé příznaky světa (`string \| number \| boolean`) |
| `decisionHistory[]` | `{episode, roundId, question, winningOptionId, winningLabel, method, totalWeight, decidedAt}` |
| `storyLog[]` | kronika dílů `{episode, title, summary}` – kontext pro další scénáře |
| `activeRoundId` | ID otevřeného hlasování |

### Postava — `Character` (`data/seed/characters.json`)

`id` (slug), `name`, `nickname`, `role`, `description`, `personality[]`, `catchphrases[]`,
`constraints[]` (závazná pravidla pro scenáristu), `canSpeak` (false = jen pantomima – hlídá to
i `assembleEpisode`), `status` (`active`/`absent`/`retired`), `relationships[]`,
**`voice`** `{provider, voiceId, style, language}` a **`visual`** `{provider, referenceImages[], palette[], styleNotes}`
– zástupná pole pro budoucí TTS a generování obrazu.

### Hlasovací kolo — `VotingRound` (`data/seed/rounds.json`)

| Pole | Význam |
|---|---|
| `forEpisode`, `question`, `context` | o čem a pro který díl se hlasuje |
| `options[]` | 2–4 možnosti `{id: A–D, label, description, effects: {treasuryDelta, setFlags}}` |
| `votes[]` | `{voterId, optionId, boost, weight = 1 + boost, castAt}` |
| `rules` | `{quorumWeight, tieBreak: fallback \| seeded-random, fallbackOptionId, maxBoostPerVote}` |
| `status` | `open` → `closed` (vyhodnoceno) → `consumed` (vznikl díl) |
| `result` | `{winnerOptionId, method: majority \| tie_break \| fallback_quorum, tally[], totalVotes, totalWeight, note, decidedAt}` |
| `episodeId` | díl, který z kola vznikl |

Fanoušci (`voters.json`): `{id, displayName, points, votesCast, joinedAt}`.

### Scénář dílu — `EpisodeScript` (`data/runtime/episodes/ep-XXX.json`)

```
EpisodeScript
├─ id, episodeNumber, title, logline, synopsis
├─ basedOn {roundId, question, winningOptionId, winningLabel, resolutionMethod}
├─ generatedBy {mode: claude|template, model, generatedAt, note, usage}
├─ cast[], estimatedDurationSec
├─ scenes[]
│   └─ {sceneNumber, locationId, timeOfDay, summary,
│       shots[]: {shotNumber, shotType, durationSec,
│                 characters[]        ← postavy v záběru
│                 action              ← akce / pohyb
│                 emotions[]          ← {characterId, emotion}
│                 dialogue[]          ← {characterId, text, emotion, delivery}
│                 soundNotes          ← hudba, ruchy, atmosféra
│                 visualNotes}}       ← kompozice, kamera, světlo, pózy
├─ continuityNotes[], worldFlags{}
├─ nextVote {question, context, options[]}  → z toho se otevře další kolo
├─ nextRoundId
├─ qa {warnings[]}                         ← co opravilo assembleEpisode
└─ production {status, steps[]}            ← výsledky postprodukčních fází
```

LLM (i šablona) vrací jednodušší **`EpisodeDraft`** (`script-generator/draft-schema.ts`): bez ID,
číslování a metadat; ID postav a lokací jsou v JSON schématu enumy. Finální `EpisodeScript` z něj
sestaví `assembleEpisode`, která navíc:

- převede repliky němých postav na akci,
- doplní mluvčí do záběru, ohlídá délky záběrů (1–60 s),
- omezí dopady dalšího hlasování na kasu (±100), zajistí 2–4 možnosti,
- znormalizuje klíče příznaků (`„Nový Brankář!“` → `novy_brankar`).

## Jak rozšiřovat

**Nový poskytovatel (např. TTS):**
1. `src/integrations/audio/elevenlabs-audio.ts` – třída implementující `AudioProvider`
   (vstup `ProductionContext`, výstup `AudioResult` s vyplněným `audioFile` u každé repliky, `status: "done"`).
2. Zaregistrovat v `src/integrations/index.ts` (`registry.audio.elevenlabs`).
3. `AUDIO_PROVIDER=elevenlabs` v `.env`, klíče jako další proměnné prostředí.

**Jiné úložiště:** implementuj `Repository` (`src/storage/repository.ts`) a předej ho do
`new SeriesApp({ repo })`.

**Jiný model / prompt:** `CLAUDE_MODEL`, `CLAUDE_EFFORT`; text promptu je v
`src/script-generator/prompt.ts` (stabilní část v system promptu s `cache_control` – při sérii
generování se cachuje).

**Změna datového modelu:** uprav schéma v `src/domain/`, seed data a spusť `npm run schemas` a `npm run check`.
