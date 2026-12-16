# Architektura a datové modely

## Principy

- **Doména odděleně od infrastruktury.** `domain/` obsahuje jen schémata (Zod) a typy. Logika ve
  `world-state/` a `voting/tally.ts` jsou čisté funkce; služby pracují přes rozhraní `Repository`.
- **Jedno místo pravdy o datech.** Zod schémata validují vše, co se čte z disku i co přichází z API
  a z LLM. Z nich se generují JSON Schema (`/schemas`) i typy TypeScriptu.
- **Zaměnitelné části.** Úložiště (`Repository`), generátor scénářů (`ScriptGenerator`) i každá
  postprodukční fáze (`TTSProvider`, `VisualAssetProvider`, `VideoRenderer`, `EpisodePublisher`) jsou rozhraní.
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
POST /api/episodes/:id/video | cli video
  └─ pipeline/video-pipeline.ts › generateEpisodeVideo   (viz „Vizuální vrstva a střižna“)
POST /api/pipeline/run | npm run run-pipeline | plánovač (PIPELINE_AUTORUN_SEC) | GitHub Actions | cron
  └─ app.runPipeline  (souborový zámek data/runtime/.pipeline.lock)
       └─ automation/runner.ts › runPipeline   (viz „Automatizace a publikace“)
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

Střižna (krok 4) bere ze studia časy scén, záběrů a replik a z `audio-manifest.json` hudbu, efekty a úseky pro ducking.

## Vizuální vrstva a střižna (`src/visual`, `src/renderer`)

```
POST /api/episodes/:id/video {preview?, seconds?, from?} | cli video [--preview]
  └─ pipeline/video-pipeline.ts › generateEpisodeVideo
       0. renderer.check() – chybí FFmpeg → 503 renderer_unavailable (nic se nezmění)
       1. visual/plan.ts › buildEpisodeVisualPlan (čistá funkce) → visual-plan.json
            segmenty: intro [0, start scény 1] → scény [start, start další scény] → outro [konec, celková délka]
            buildSceneVisualPlan(scene): pozadí (+ tónování denní doby) │ kamera (cameraFor: nájezd/odjezd/švenk)
              │ stavy (shotStates: kdo je v záběru, framingFor, stagePositions, mluvčí = talking + zvětšení,
              │        ostatní ztlumení s výrazem z emoce – expressions.ts) │ tabule │ titulky (subtitleCues)
       2. visual/compose.ts › composeLayers
            VisualAssetProvider.background/character → PNG (knihovna │ vygenerováno │ vestavěná kresba)
            svg.ts: vrstva scény (pozadí + postavy, supersample kvůli kameře) a vrstva rozhraní (RGBA)
            raster.ts: SVG → PNG (@resvg/resvg-js + DejaVu), PNG deduplikované podle hashe obsahu
            storyboard: náhled každého záběru (jen plný render)
       3. subtitles.srt / .vtt (+ titulky pro vyrenderovaný úsek)
       4. VideoRenderer.render → FFmpegRenderer
            segment = concat(PNG vrstvy scény) → fps → zoompan (smoothstep) ┐
                      concat(PNG vrstvy rozhraní) ──────────────────────────┴ overlay → fade → libx264
            segmenty souběžně (FFMPEG_JOBS) → concat -c copy
            mux: episode-dialogue.wav + cues z manifestu (loop, adelay, ducking) → amix → alimiter → AAC,
                 SRT jako mov_text, +faststart
       5. mp4-probe.ts › probeMp4 – ověří délku a stopy (bez ffprobe); odchylka > 1 snímek → upozornění
       6. episode.video {plan, assets, subtitles, storyboard, full | preview} + kroky visual/render
            plný render → production.status = produced; náhled stav dílu nemění
```

**Výtvarný styl (krok 14).** Vestavěná kresba míří na vesnický kreslený seriál: zimák je světlá dřevěná
oblouková hala s okny do zasněžené vesnice (kostel, chalupy), visícími lampami, bílými mantinely s modrým
a žlutým pruhem a světle modrým poškrábaným ledem (`art/backgrounds.ts › stadium`, `villageWindow`).
Úvodní karta je jako náhledovka: velký nápis s tlustým tmavým obrysem (`TextOp.outline` → `paint-order="stroke"`)
a pod ním parta dílu na ledě (`plan.ts › titleLineup` – až 5 nejčastějších mluvčích, uprostřed ten s nejvíc
replikami s vyjeveným výrazem). Cedule v rozích, popisek místa a karty hlasování jsou světlé „samolepky“
(krémová plocha, tlustý obrys, tmavý text, hlavička v barvě mantinelu); postavy jsou v celku i polocelku větší
(`config/visual.json › characters`) a noc tónuje obraz jen lehce, aby zůstal veselý.

**Krok 15 – živější obraz.** `visual/voice.ts` spočítá z dialogové stopy (`audio.fullMixPath`, jen hlasy) obálku hlasitosti
po 10 ms. `compose.ts` z ní (1) rozdělí stav s mluvčím na úseky otevřené/zavřené pusy (`mouthSpans`, min. 2 snímky,
zavřená pusa = `CharacterRequest.mouthClosed` → `talking-closed.png` v knihovně, ve vestavěné kresbě `withClosedMouth`),
při otevřené puse postavu o 1,4 % natáhne; (2) rozdělí titulek na slova (`wordTimes`: úsek s hlasem podělený podle
délky slov) a vrstvu rozhraní přepíná na začátku každého slova (`UiContent.activeWord`). Stejné snímky se ukládají jen
jednou, takže na stav vzniknou 2 PNG scény. Přechody: `plan.ts` nastaví `transition.stingerIn/Out` (místo prolínačky),
`compose.ts` vloží do vrstvy rozhraní snímek po snímku `stingerSvg(p)` – půlka na konci segmentu, půlka na začátku
dalšího, v p = 0,5 zakrývá celý obraz. Promo (`src/promo.ts`, `config/promo.json`) se při načtení rozdělí do
`audio.narration.promoSentence`, `visual.promo` (karta `kind: "promo"` na konci výzvy), `distribution.promo`
a `publish.metadata.promoLines`. AI obrázky: `providers/gemini-image.ts` (generateContent, `responseModalities: IMAGE`,
reference při úpravě výrazu) + `chroma.ts` (FFmpeg colorkey + ořez podle alfy); `app.generateAssetPack` dávkuje
a hlídá rozpočet.

**Časování:** osa se dělí na snímky globálně, `frame = round(t × fps)`; segment má `round(end×fps) − round(start×fps)`
snímků, takže se zaokrouhlení nesčítá a každý střih sedí na ±½ snímku od `startTimeSeconds` scény. Zvuk se
skládá zvlášť a přesně podle osy studia.

**Náhled:** `preview: true` → nižší rozlišení a fps z `config/visual.json › preview`, úsek `[from, from + seconds]`;
skládá a renderuje se jen to, co do úseku zasahuje (typicky ~3 s).

**Knihovna obrázků** (`VISUAL_ASSETS_DIR`, viz `assets/README.md`):
`LocalAssetProvider` hledá `world.locations[].visual.variants[denní doba]` → `backgrounds/<id>--<doba>.png` →
`visual.background` → `backgrounds/<id>.png`; u postav `characters[].visual.expressions[výraz]` →
`characters/<id>/<výraz>.png` a pak náhradní výrazy (`talking → happy → neutral`…). Co chybí, nakreslí vestavěná kresba (`src/visual/art/`)
(cache `OUTPUT_DIR/.visual-cache/placeholders/`). `ExternalImageProvider` (OpenAI Images, `POST /v1/images/generations`
a `/v1/images/edits`) generuje jen chybějící obrázky, ukládá je do knihovny a další výrazy postavy dělá úpravou
jejího neutrálního obrázku; při chybě nebo vyčerpaném `maxImagesPerRun` se vrátí k lokální knihovně.

## Automatizace a publikace (`src/automation`, `src/publisher`)

```
app.runPipeline(opts)                                 automation/runner.ts
  0. closeExpired / closeNow → app.closeRoundAndGenerate     (kroky close_voting + script)
  1. pro každý rozpracovaný díl, kroky audio → video → package → approval → publish:
       facts = RunStore.facts(n)        díl, kolo, soubory na disku, otisk balíčku, záznam běhu
       krok hotový (state.ts › isStepDone)?  → přeskočit (idempotence), pokud není --force
       approval  → zastavit („čeká na schválení“)
       automat + consecutiveFailures ≥ maxAttempts → zastavit („blocked“), ručně: retry
       jinak app.<krok>() – každý si zapisuje started → done | failed(důvod, kód) do RunStore
  2. RunReport → CLI výpis / GitHub job summary / JSON z API

stav dílu = state.ts › deriveStage(facts)       ← nikdy se neukládá „naslepo“, vždy z faktů
  published   publikace platí (živá navždy; dry-run jen v dry-run režimu a pro aktuální otisk)
  failed      failure.step ještě není hotový
  approved    schválení pro aktuální otisk (v dry-run bez requireApproval automaticky)
  awaiting_approval  balíček odpovídá aktuálnímu otisku
  video_ready / audio_ready / script_ready / voting_closed / draft
```

- **Otisk balíčku** (`publisher/package.ts › packageFingerprint`) = sha256 z obsahu dílu, časů audia a videa
  a nastavení publikace. Nové audio/video nebo změna šablon → starý balíček i schválení přestanou platit.
- **`RunStore`** (`automation/run-store.ts`) zapisuje `PipelineRun` přes `repo.commit({ runs })` pod zámkem
  aplikace; `toView` z něj dělá přehled pro CLI, API a dashboard. Volat ho **mimo** `lock.run` (zámek není reentrantní).
- **Publikace** (`pipeline/publish-pipeline.ts`): `prepareEpisodePackage` → `publisher/package.ts ›
  preparePublicationPackage` (metadata, kapitoly, klipy, náhled, kvalita; atomicky do `publish/`);
  `publishEpisodePackage` → kontrola otisku, schválení, kvality (živě) a `publisher.check()` → `publisher.publish()`.
  Nesplněné předpoklady (chybí schválení, starý balíček) jsou odmítnutí, ne chyba kroku.
- **YouTube** (`publisher/youtube.ts`): refresh token → access token, `videos.insert` (resumable, session URI
  uložená před nahráváním), bloky po násobcích 256 KiB, 308 + `Range`, retry 5xx s exponenciálním čekáním
  a `Retry-After`, dotaz na stav po výpadku, 404 → nová session; pak `thumbnails.set`, `captions.insert`
  (multipart), `playlistItems.insert`. Stav v `publication/youtube-upload.json` brání duplicitnímu nahrání.

### Běh pipeline — `PipelineRun` (`data/runtime/pipeline-runs.json`)

| Pole | Popis |
|---|---|
| `id`, `episodeNumber`, `episodeId`, `roundId` | `run-ep-001`; díl a kolo, ze kterého vznikl |
| `stage` | poslední odvozená fáze (pro přehled; rozhoduje vždy `deriveStage`) |
| `steps.<krok>` | `{status: running\|done\|failed, attempts, consecutiveFailures, startedAt, finishedAt, note}` |
| `failure` | `{step, reason, code, at, attempt}` – zobrazuje se, dokud krok nedoběhne |
| `approval` | `{status: approved\|rejected, by, note, at, packageFingerprint}` |
| `publication` | `{publisher, dryRun, at, packageFingerprint, url, externalId, receiptPath, note}` |
| `history[]` | události `started/done/failed/approved/rejected/published` s `trigger` (max. 200) |

## Kvalita dílu, klipy, import hlasů a přehled (krok 6)

```
closeRoundAndGenerate → assembleEpisode → prepareScriptPacing         pipeline/pacing-pipeline.ts
                                            autoSplitEpisode (pacing/split.ts) – čistá funkce
                                            analyzePacing → episode.pacing (souhrn) – v téže transakci
generateEpisodeAudio:  analyzePacing (odhad) → pacing-report.json → enforce=block && fail → 422 pacing_failed
                       … TTS, časová osa …  → analyzePacing (změřeno) → episode.pacing.measured = true
preparePublicationPackage → planClips → renderEpisodeClips (episodes/<id>/clips)   clips/select.ts, clips/render.ts
                          → (app) writeEpisodeReport                                 pipeline/report-pipeline.ts
VotesIngestionProvider.collect() (mimo zámek) → ingestBatch (pod zámkem)            ingestion/engine.ts
```

- **Odhad času** (`pacing/estimate.ts › episodeTimeline`): stejná pravidla jako zvukové studio – znaky/s
  (`charsPerSecond`, mock TTS má stejnou hodnotu), rychlost hlasu postavy, pauzy mezi replikami, náběh a dojezd
  záběru, minimum záběru, úvod a výzva vypravěče. Má-li díl audio, použijí se změřené časy.
- **Statické místo** = úsek bez „změny obrazu“: začátek scény, nový záběr s jiným typem nebo obsazením, změna
  mluvčího, úvodní/závěrečná tabule. `visualChanges()` vrací časy změn, nejdelší mezera = `longestStaticSec`.
- **Skóre** = 100 − penalizace (chyba 20, varování 6, info 1; jeden typ nálezu max. 30).
- **Auto-split** dělí text po větách → klauzích → slovech (`splitText`), skupiny replik po ≤ `maxShotSec`
  a ≤ `maxLinesPerShot`; kusy střídají typ záběru, zrcadlí pořadí postav a posluchači dostanou reakci
  (`expressionForEmotion` v renderu vybere jiný výraz). Díl s audiem nedělí (`--fix` audio/video zahodí).
- **Klipy:** skóre záběrů pro humor (pointa, výměna replik, komické postavy, gag) a zvrat (peníze, rozhodnutí,
  silné emoce, druhá půlka); okno se rozšiřuje o sousední záběry do `minSec`–`maxSec`, bez překryvu, přednostně
  různé scény. Výzva = konec dílu (od začátku poslední scény, max. `maxSec`). Otisk (`clipsFingerprint`)
  z videa, výběru a nastavení – stejný otisk a existující soubory = žádný nový střih. 9:16 se dělá z 16:9 klipu.
- **Import:** `normalizeBatches` převede formáty na `IngestionBatch`; `ingestBatch` (1) události přes
  `castVote`/`recordInteraction` (idempotence `requestId`), (2) souhrny: rozdíl proti `round.external[zdroj]`
  × body × `multiplier`, strop `maxPointsPerRound`, záporná oprava ≤ dosud přinesené body (ledger `adjustment`),
  příspěvky `ext.<zdroj>`, milníky; `tallyVotes` přičte `round.external[].votes × voteWeight`.
- **Report** (`reporting/episode-report.ts`) je čistá funkce nad dílem, světem, během, koly, manifestem audia,
  reportem tempa a klipy; `stepTimings` páruje `started → done/failed` z `PipelineRun.history`.

## Provoz: rozpočet, zálohy, kontrola kvality, prostředí (krok 7)

```
loadConfig ─► resolveEnvironment(APP_ENV) ─► dataDir / outputDir profilu, paidApis=false → šablona+mock+local
             └► applyOperationsOverrides  ─► stropy × budgetScale, BUDGET_*, QUALITY_GATE, SNAPSHOTS
SeriesApp.init ─► claimDirectory(dataDir[, outputDir]) ─► .environment.json (jiné prostředí → 409 environment_mismatch)

guardedClose (uzavření kola)
  ├─ scriptDeps: BudgetKeeper.check("llm", odhad tokenů)      MIMO zámek (Mutex není reentrantní)
  │     proceed → Claude · fallback → TemplateScriptGenerator (generatedBy.note) · block → 409 budget_exceeded
  ├─ lock.run: takeSnapshot("before_close") → closeRoundAndGenerateEpisode → commit
  └─ recordScriptSpend: actualLlm(generatedBy.usage) → budget-ledger.json
generateEpisodeAudio
  └─ ttsForBudget: estimateEpisodeSpeech (jen klipy mimo .tts-cache) + scope (scény, repliky, znaky)
        fallback → MockTTSProvider · po uložení recordTtsSpend (actualTts z audio-manifestu)
generateEpisodeVideo
  ├─ assetsForBudget: images (počet chybějících obrázků ≤ maxPerRun) fallback → lokální knihovna
  ├─ render → runVideoGate (manifest, mix, klipy replik, MP4 stopy a délka, titulky, plán × časová osa)
  └─ uloží episode.qualityGate.video + krok qa_video → quality-gate.md → block && fail → 422 quality_gate_failed
prepareEpisodePackage
  └─ runPackageGate (soubory balíčku, otisk, kapitoly, klipy) → qualityGate.package + krok qa_package
automation/run-store › facts: videoGateFailed / packageGateFailed (jen enforce=block a stejný subjekt)
  → fáze zůstane „render“ / „package“, run-pipeline nepokračuje k schválení
```

- **Účetní kniha** `DATA_DIR/budget-ledger.json` (`BudgetLedgerSchema`): `entries[]` = `{at, day, service,
  episodeId, amount, currency, detail}`, `decisions[]` = posledních 300 rozhodnutí hlídače mimo `proceed`.
  Den se počítá v `budget.timezone` (`Intl`, en-CA). Zápis `*.tmp` + `rename`.
- **Hlídač** (`budget/guard.ts › checkBudget`) je čistá funkce: odhad + útrata dne/dílu proti stropům celkem
  i po službách a limity rozsahu → `proceed | fallback | block | warn` s důvody a hláškou. Bez levnější náhrady
  se `fallback` mění na `block`.
- **Záloha** (`snapshots/store.ts`) = `Repository.exportState()` (svět, postavy, fanoušci, kola, díly)
  + metadata (`reason`, `trigger`, `note`, souhrn) a sha256 obsahu; ověří se při čtení. `rollbackToSnapshot`
  odmítne jinou `schemaVersion` a živě publikované díly bez `force`, udělá pojistnou zálohu, prodlouží
  prošlé otevřené kolo o `reopenGraceMinutes`, zavolá `restoreState()` (jedna transakce journalem; soubory dílů,
  které v záloze nejsou, se smažou) a výstupy odstraněných dílů přesune do `OUTPUT_DIR/rolled-back/`.
- `reset` a automatická záloha při změně schématu zachovají `.environment.json`, `snapshots/` a
  `budget-ledger.json` (`PRESERVED_ON_RESET`).

## Komunitní smyčka, katalog nápadů a analytika (krok 8)

```
SeriesApp.createCommunityEvent / vote / suggest / close / moderate   (pod zámkem, mutateCommunity → commit světa)
  └─ community-events/engine.ts – čisté funkce nad world.community.events
        proposed ─approve─► open (poll / challenge / trigger) ─► approved ─► used (díl N)
                    └──────────────── reject ──► rejected        open ─ termín bez hlasů ─► expired

closeVotingRound → NextRoundPlan (pipeline/episode-pipeline.ts › planNext)
  ├─ refreshCommunity(svět po rozhodnutí, kola vč. uzavřeného) – prošlá hlasování, výzvy, milníky kasy
  ├─ eventsForEpisode(n, maxPerEpisode) → buildCommunityBriefs → ScriptGenerationInput.community
  ├─ pickFromLibrary(katalog, svět, n, cooldown, seed = id kola) → ScriptGenerationInput.inspiration
  ├─ generátor (Claude: povinná sekce promptu „## Komunita“ + „## Katalog nápadů“; šablona: template-community.ts)
  ├─ generateEpisodeScript › checkCommunityIncorporation → episode.community + QA varování „Komunita: …“
  └─ updateWorld: markEventsUsed + recordLibraryUsage  ← ve STEJNÉ transakci jako díl a nové kolo

AnalyticsService.refresh()  (vlastní Mutex, best effort – chyba analytiky nezastaví produkci)
  rounds + episodes + pipeline-runs + budget-ledger → computeRoundMetrics / computeEpisodeMetrics
  + interventions (zapsané) + deriveInterventions(run) (opakování po chybě, zamítnutí)
  → DATA_DIR/analytics.json (odstraněné záznamy s removedAt) → buildAnalyticsReport → formatAnalyticsReport
```

- **Stav komunity** je součást `WorldState` (`community: {events, libraryUsage}`, výchozí prázdné – bez zvýšení
  `schemaVersion`). Díky tomu ho pokrývají zálohy, návrat i atomická transakce s dílem.
- **Události** (`src/domain/community.ts › CommunityEventSchema`): `kind`, `status`, `source` (divák / tým / systém),
  `scriptHint`, `priority` 1–3, `targetEpisode`, volitelně `poll` (otázka, `field` text/character/match/location/custom,
  možnosti s hlasy, jeden hlas na fanouška, návrhy diváků, `minVotes`, `closesAt`), `challenge` (metrika, cíl, okno,
  postup, odměna), `trigger` (milník nebo celková vybraná částka), `result`, `usedInEpisode`, `moderation`.
- **Postup výzvy** se počítá z příspěvků všech kol v okně výzvy (`contributions`); import ze sítí je jeden souhrnný
  příspěvek `ext.<zdroj>` s počtem v poznámce.
- **Podklady pro scénář** (`brief.ts › CommunityBrief`): instrukce podle typu, `mustMention` (fráze, která musí
  v dílu zaznít – vítězné heslo, název), postava/lokace z hlasování, poděkování autorovi. Kontrola hledá frázi
  v replikách, akcích, poznámkách a shrnutí (bez diakritiky; při přeformulování stačí 60 % významových slov).
- **Katalog** (`src/story-library/`): `pickFromLibrary` je deterministický (seed = id kola). Filtruje podle
  `requires` (postavy aktivní, lokace, příznaky / jejich absence) a `cooldownEpisodes`, penalizuje štítky z
  posledních `tagCooldownEpisodes` dílů (`0.35^shoda`) a zvýhodní nikdy nepoužité (×1,5). `how: used` = šablona
  nápad opravdu použila, `offered` = nabídnuto Claude (taky se neopakuje).
- **Ruční zásahy** (`InterventionSchema`): explicitně se zapisují `pacing_fix`, `rollback`, `manual_ingest`, `reset`,
  `force_rerun`, `gate_recheck`, `community_moderation`; `retry` a `rejection` se odvozují z `PipelineRun.history`
  (spouštěč `cron`/`ci`/`scheduler`/`auto` = automatika, nezapočítá se).
- `analytics.json` je v `PRESERVED_ON_RESET` a kopíruje se i do zálohy při změně schématu.

## Formáty dílů a vícekanálová distribuce (krok 9)

```
close --mode daily_short|full_episode   (bez volby: config/production.json › formats.default, „auto“ = každý N-tý díl hlavní)
  └─ episode-pipeline › planNext: formát → délka (lengthRangeFor), limit scén a komunitních událostí,
       délka dalšího kola (roundHours), rekapitulace krátkých dílů (recapSince) → generátor
       └─ EpisodeScript.format + recap; kronika světa (storyLog) si formát pamatuje

video <id> [--format 16:9|9:16]
  └─ video-pipeline: hlavní poměr = formát dílu (hlavní 16:9, krátký 9:16); druhý poměr = varianta
       visual/layout.ts › computeLayout(aspect) → bezpečné zóny, místa postav, titulky, tabule, hlasovací karty
       → visual-plan[-9x16].json → vrstvy → episode[-9x16].mp4  (varianta: episode.video.variants[], bez změny stavu běhu)

po videu / balíčku / publikaci (autoPlan)  |  distribution plan <id>
  └─ distribution/ › DistributionService.plan: výstupy dílu (hlavní video, upoutávka 9:16) × povolené platformy
       → texty (texts.ts) do OUTPUT_DIR/episodes/<id>/distribution/<platforma>-<výstup>.txt|.json
       → DATA_DIR/distribution.json (stavy) + OUTPUT_DIR/distribution-calendar.md
```

**Jeden svět, dva formáty.** Krátký i hlavní díl vznikají ze stejného uzavření kola nad stejným `WorldState` –
sdílí číslování dílů, kasu, příznaky, kroniku i hlasovací kola, takže na sebe navazují bez rozporů. Liší se jen
„režií“: krátký díl má 45–75 s (cíl 60 s), nejvýš 3 scény, rychlejší tempo (`formats.daily_short.pacing` přepíše
`pacing`), nejvýš 1 komunitní událost, kolo 24 h a na konci jasnou volbu A/B („Hlasujte hned“). Hlavní díl (≥ 8 min)
navíc dostane **rekapitulaci** krátkých dílů od posledního hlavního dílu (`episode.recap`): generátor ji zapracuje
do úvodu, vypravěč ji řekne („Minule jste viděli…“) a objeví se v popisku na YouTube. Tempo, kontrola kvality,
report i analytika berou cílovou délku podle formátu (`pacingFor`, `targetSecForFormat`).

**Povinné minimum délky.** Hlavní díl má `minSec` 480 (`formats.full_episode`, cíl 540 s). `pacingFor` ho předá
kontrole tempa (díl pod minimem = chyba `too_short` bez ohledu na toleranci), `runVideoGate` dostane `minSec`
(kontrola `video.minLength`) a `generateEpisodeScript` při kratším scénáři od Clauda jednou zavolá generátor
znovu s `lengthFeedback` (pokyn v promptu „OPRAVA DÉLKY“) a ponechá delší verzi; když ani ta nestačí, přidá
QA varování. Formát jde vypnout (`formats.<režim>.enabled`) – `assertFormatEnabled` pak volbu odmítne (409
`format_disabled`) a `defaultFormatFor` vrací `full_episode`. Ve výchozím stavu je `daily_short` vypnutý.

**Rozložení podle poměru stran (`src/visual/layout.ts`)** – čisté funkce, souřadnice jako zlomky šířky/výšky:

| | 16:9 (1920×1080) | 9:16 (1080×1920) |
|---|---|---|
| Bezpečná zóna | 3 % po stranách, 4 % nahoře/dole | x 6–86 %, y 10–78 % (mimo horní lištu, sloupec tlačítek vpravo a spodní popisek aplikací) |
| Postavy | do šířky (jako dřív), nohy na zemi | střed obrazu, rovnoměrně rozestavené, větší (výška z `profiles["9:16"].characters`) |
| Obličeje | – | `fitFigure` posune / zmenší postavu, aby obličej (`FACE_BOX` 2:3 spritu) byl v bezpečné zóně a mimo titulky, tabule i popisek |
| Titulky | dole, 92 % šířky | nad spodní lištou (y ≤ 77 %), užší řádky (`maxCharsPerLine` 26), max. 2 řádky |
| Tabule (kasa, skóre) | pravý horní roh | pod horní lištou přes šířku obrazu, řádky navíc se vynechají |
| Titulní a hlasovací karta | jako dřív | víc řádků, menší písmo, karty možností nad titulky |

Test `tests/layout.test.ts` ověřuje pro oba poměry, že rezervované oblasti leží v bezpečné zóně a mimo UI platforem,
obličeje 1–4 postav při všech záběrech nic nepřekrývá a titulky / tabule / karty se vejdou.

**Publikační kalendář (`src/distribution/`)** – záznam = díl × platforma × výstup (`full_episode`, `daily_short`,
`teaser`), id `ep-003:tiktok:teaser`. Stavy `prepared → scheduled → published`, kdykoli `skipped` (zpět jen do
`prepared`); `published` je konečný a další `plan` ho nemění. `ready=false` + `blockers`, když chybí soubor, nesedí
poměr stran nebo je video na platformu moc dlouhé. Sloty: `platforms.<id>.slots` (místní čas `timezone`, správně přes
letní čas), `weekdays`, `offsetMinutes`, předstih `leadMinutes`, jeden výstup na slot a platformu. YouTube záznam
hlavního dílu přebírá stav z publikační pipeline (kroky 5–8). V `DRY_RUN` je „zveřejnění“ jen záznam.

Texty (`texts.ts`): styl `long` (YouTube, Facebook, web) = háček, synopse, rekapitulace, kapitoly, výzva
k hlasování s odkazem, hashtagy, připnutý komentář; styl `short` (Shorts, TikTok, Reels) = háček + volba A/B
+ hashtagy. Krátký díl vyzývá hlasovat hned, upoutávka odkazuje na celý díl. Limity délky názvu a popisku hlídá
`clip` (výzva k hlasování se nezkrátí).

## Vlastní hlas (krok 13)

```
episode ─► speechUnits (stejný seznam vět jako u TTS) ─► voiceover.ts: Word (.docx, ruční zip bez komprese, bez závislostí)
uživatel čte, nahrává ─► POST /recording ─► FFmpeg → mono 24 kHz WAV ─► alignment.ts
    10ms RMS → maska řeči → pauzy ≥ minPause → DP: N−1 řezů z {pauzy + mřížka vynucených řezů}
    cena = |ln(délka kusu / očekávaná z počtu znaků)| + penalizace řezu (krátká pauza, vynucený řez)
             ▼
   recording/clips/<klíč>.wav ─► RecordedProvider (TTSProvider, noCache, TTSRequest.key) ─► renderEpisodeAudio beze změny
   timeline.padTimelineToMinimum: pod minimem prodlouží pauzy / dohrání záběrů (jen do mezí), jinak přesně řekne, kolik chybí
```

`TTSRequest.key` (`intro`, `outro`, `lineKey`) vybírá klip; `TTSProvider.noCache` brání tomu, aby se klipy z nahrávky
brali z cache podle textu (dvě stejné věty jsou dva různé kusy).

## Zvuk zdarma, retence a Studio (krok 11)

```
scénář ─► TTS (ElevenLabs | Gemini „Puck“ | Piper offline | mock) ─► klipy replik (WAV, 24 kHz u Piperu)
             │ Piper: spawn piper --model … (text na stdin) → FFmpeg: rubberband (výška postavy), EQ, komprese
             ▼
        časová osa (buildTimeline) ─► sound-design.planCues: hudba (znělka, podkres scén, napětí),
                                       SFX z poznámek scénáře + přechody mezi scénami + cink u hlasování
             ▼
        soundtrack.renderSoundtrack: synth.ts (procedurální hudba a efekty, bez souborů a licencí)
             → ducking pod řečí → audio/episode-mix.wav (+ stopy audio/music/*.wav, audio/sfx/*.wav)
             ▼
        render videa: má-li díl mixPath, použije hotový mix (jinak míchá dialog + cue jako dřív)
```

- `src/audio/providers/piper-tts.ts` – `PiperProvider` (stejné rozhraní `TTSProvider` jako ElevenLabs/mock),
  `src/audio/piper-install.ts` – stav a stažení (curl + tar, platformy Windows/Linux/macOS), CLI `voices`,
  API `GET /api/voices`, `POST /api/voices/install` (běží na pozadí, dashboard se ptá na průběh).
  `SeriesApp.tts` je líný getter – po instalaci se poskytovatel vybere znovu bez restartu.
- Retence: `EpisodeScript.hook`, cold open jako 1. scéna, pilot (díl 1) s představením postav, vypravěč
  `{hook}` v šabloně úvodu (`pilotIntroTemplate` pro 1. díl), punch-in = `CameraMove.punches[]` → v FFmpeg
  `zoompan` jako `between(t, a, b)`, end screen = poslední řádek tabule `vote`.
- Dashboard: záložka 🏠 Studio (`renderStudio` v `public/app.js`) počítá kroky z posledního dílu a nabízí jedinou
  hlavní akci (uzavřít kolo → `POST /api/episodes/:id/produce` → publikace).

## Datové modely

Kompletní definice: `src/domain/*.ts`, JSON Schema: `schemas/*.schema.json`.

### Stav světa a kasy — `WorldState` (`data/seed/world.json`)

| Pole | Význam |
|---|---|
| `series` | „bible“ seriálu: název, logline, tón, publikum, jazyk, cílová délka dílu |
| `schemaVersion` | verze datového modelu (4) |
| `treasury.balance`, `totalRaised`, `totalSpent`, `currency` | klubová kasa |
| `treasury.ledger[]` | účetní kniha: `{at, kind: contribution\|boost\|cost\|effect\|adjustment, delta, balanceAfter, reason, episode, refId}` |
| `milestones[]` | `{id, title, threshold \| null, reached, reachedAtEpisode, unlockFlag, unlockedBy}` |
| `currentEpisode` | číslo posledního hotového dílu |
| `locations[]` | `{id, name, description, visualNotes, visual: {background, variants{morning\|day\|evening\|night}, palette[]}}` |
| `flags` | trvalé příznaky světa (`string \| number \| boolean`) |
| `decisionHistory[]` | `{episode, roundId, question, winningOptionId, winningLabel, method, outcome: funded\|fallback, appliedLabel, cost, spent, totalWeight, decidedAt}` |
| `storyLog[]` | kronika dílů `{episode, title, summary}` – kontext pro další scénáře |
| `activeRoundId` | ID otevřeného hlasování |

### Postava — `Character` (`data/seed/characters.json`)

`id` (slug), `name`, `nickname`, `role`, `description`, `personality[]`, `catchphrases[]`,
`constraints[]` (závazná pravidla pro scenáristu), `canSpeak` (false = jen pantomima – hlídá to
i `assembleEpisode`), `status` (`active`/`absent`/`retired`), `relationships[]`,
**`voice`** (Voice Registry) `{voiceId, description, language, speed 0.7–1.2, stability, similarityBoost, styleExaggeration, deliveryNotes}`
a **`visual`** `{provider, referenceImages[], palette[], styleNotes, expressions{neutral|talking|surprised|tired|happy|angry|worried|sad: cesta}, heightScale}`
– obrázky výrazů z knihovny, relativní výška postavy na scéně, barvy a styl pro zástupné/generované obrázky.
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
| `external[]` | krok 6: `{source, label, votes: {A: n}, interactions: {like: n}, voteWeight, points, batches[{batchId, at, mode, provider, pointsDelta, votesDelta, note}], updatedAt}` – poslední součty ze zdroje |

Fanoušci (`voters.json`): `{id, displayName, points, votesCast, joinedAt, followedAt}`.

Ekonomika (`config/economy.json`, schéma `schemas/economy-config.schema.json`):
`interactions.{typ}: {label, points, limit: {scope: round|lifetime, max}}`, `boost`, `wallet`, `round`.

### Scénář dílu — `EpisodeScript` (`data/runtime/episodes/ep-XXX.json`)

```
EpisodeScript
├─ id, episodeNumber, title, logline, hook, synopsis   ← hook = háček, první věta vypravěče (krok 11)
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
├─ audio {provider, silent, totalDurationSeconds, targetDurationSeconds, lines, narration[], manifestPath, …} | null
├─ pacing {checkedAt, status: pass|warn|fail, score, measured, estimatedSec, targetSec,
│          issues {error, warn, info}, autoSplit {lines, shots} | null} | null   ← krok 6
├─ video {planPath, segments, states, subtitles, boards, assets{library, generated, placeholder},
│         subtitlesPath, subtitlesVttPath, storyboard[], warnings[],
│         full | preview: {path, renderer, width, height, fps, fromSeconds, durationSeconds, sizeBytes, elapsedSeconds}} | null
└─ qualityGate {video, package: {stage, status, checkedAt, subject, enforce, checks[{id, label, status, detail}]} | null} | null  ← krok 7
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

**Nový zdroj hlasů (API sítě):** třída implementující `VotesIngestionProvider` (`src/ingestion/types.ts`) –
`collect()` vrací `IngestionBatch[]` (např. součty z YouTube Analytics) – plus zdroj v `config/production.json ›
ingestion.sources` (váhy, strop). Přepočet na body, idempotence a kasa jsou společné (`app.ingest(provider)`).

**Další TTS služba:** třída implementující `TTSProvider` (`src/audio/tts-provider.ts`) – vrací WAV
pro jednu repliku – a volba v `createTTSProvider` (`src/audio/index.ts`).

**Jiný generátor obrázků:** implementuj `ImageClient` (`generate`, `edit` → PNG) v `src/visual/providers/`
a použij ho v `createVisualAssetProvider` (`src/visual/index.ts`) – ukládání do knihovny, limit a fallback
zajistí `ExternalImageProvider`. Úplně jiný zdroj obrázků = vlastní `VisualAssetProvider`.

**Jiná střižna (např. Remotion):** implementuj `VideoRenderer` (`src/renderer/video-renderer.ts`) – dostane
poskládané vrstvy (PNG + časy), pohyb kamery, zvukové stopy a titulky – a vrať ji z `createVideoRenderer`.

**Nová platforma publikace (TikTok, vlastní web…):**
1. třída implementující `EpisodePublisher` z `src/publisher/types.ts` (`check()` = co chybí, `publish()` =
   nahrát z `PublicationPackage` a vrátit URL / ID / cestu k záznamu; opakované volání nesmí nahrát podruhé),
2. přidat do `createEpisodePublisher` (`src/publisher/index.ts`) a do výčtu `PUBLISHER` v `src/config.ts`,
3. `DRY_RUN=false PUBLISHER=<nový>`. Dry-run, schvalování, kontrola kvality a záznam běhu fungují beze změny.

**Jiné úložiště:** implementuj `Repository` (`src/storage/repository.ts`, včetně `exportState`/`restoreState`
pro zálohy a návrat) a předej ho do `new SeriesApp({ repo })`.

**Nová placená služba:** ceník do `config/production.json › costs`, odhad a skutečná cena do
`src/budget/estimate.ts`, služba do `BUDGET_SERVICES` + stropy (`src/budget/config.ts`, `config/operations.json`),
v `SeriesApp` `budget.check()` před voláním (s levnější náhradou) a `budget.record()` po něm, v profilu `test`
vypnout (`applyOperationsOverrides`).

**Nová kontrola kvality:** přidej kontrolu s vlastním `id` do `runVideoGate` / `runPackageGate`
(`src/quality-gate/index.ts`) – `status: pass | warn | fail`, výsledek a report se zapíší samy.

**Jiný model / prompt:** `CLAUDE_MODEL`, `CLAUDE_EFFORT`; text promptu je v
`src/script-generator/prompt.ts` (stabilní část v system promptu s `cache_control` – při sérii
generování se cachuje).

**Nový nápad do katalogu:** přidej položku do `config/story-library.json` (sekce `scenes`, `twists`, `dilemmas`,
`fallbacks`) – unikátní `id` (malá písmena, číslice, pomlčky), `title`, `text`, `tags` a volitelně `requires`
(postavy, lokace, příznaky, které musí / nesmí platit) a `weight`. Dilema navíc `question`, `context` a 2–4
`options` (cena, `treasuryDelta`, odemčené milníky, nouzové řešení). Validace: `npm run check`; náhled výběru:
`npm run cli -- library`.

**Nový typ komunitní události:** hodnotu do `COMMUNITY_EVENT_KINDS` (`src/domain/community.ts`), pravidla vzniku
v `createCommunityEvent`, instrukci pro scénáristu v `buildCommunityBriefs` (`brief.ts`), scénu pro šablonu
v `communityScene` (`template-community.ts`) a popisek v UI (`CE_KIND` v `public/app.js`).

**Nová metrika analytiky:** pole do `RoundMetricsSchema` / `EpisodeMetricsSchema` (`src/analytics/schema.ts`),
výpočet v `collect.ts`, souhrn a závěr v `report.ts` (`buildAnalyticsReport` + `formatAnalyticsReport`).

**Nová platforma v kalendáři:** id do `PLATFORM_IDS` (`src/distribution/config.ts`) a blok do
`config/distribution.json › platforms` (co přijímá, poměr stran, max. délka, limity textů, hashtagy, styl, sloty).
Texty, stavy, sloty i UI fungují beze změny; skutečné nahrávání = `EpisodePublisher` (viz výše).

**Nový formát dílu nebo poměr stran:** formát do `EPISODE_FORMATS` (`src/domain/format.ts`) + blok v
`config/production.json › formats`; poměr stran do `ASPECT_RATIOS`, profil do `config/visual.json › profiles`
a hodnoty rozložení do `computeLayout` (`src/visual/layout.ts`) – `tests/layout.test.ts` ho hned zkontroluje.

**Změna datového modelu:** uprav schéma v `src/domain/`, seed data a spusť `npm run schemas` a `npm run check`.
