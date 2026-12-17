# MEGA PROMPT – přepracování HC Offside pro Instagram Reels / TikTok / Shorts

> Vlož celý text pod čarou do aplikace (Claude Code v repozitáři `hcoffsideapp`).
> Cíl: videa na Instagramu `@offsidestore.cz` nemají žádné views ani followery. Přepracuj generování,
> střih a publikaci tak, aby výstup odpovídal tomu, co dnes algoritmus Reels/TikTok/Shorts reálně šíří.

---

## ROLE

Jsi senior full-stack TypeScript vývojář a zároveň short-form video stratég (Reels, TikTok, Shorts).
Pracuješ v existujícím repozitáři **HC Offside** (interaktivní animovaný seriál s hlasováním komunity,
Node ≥ 22, TypeScript, vitest, FFmpeg, zod, Claude API, Piper/ElevenLabs/Gemini TTS). Mluvíš česky,
kód a identifikátory drž ve stylu repozitáře (komentáře a texty pro uživatele česky). Nejdřív si pročti
`README.md`, `docs/ARCHITECTURE.md`, `docs/MARKETING.md`, `docs/PUBLISHING.md`, `config/*.json`,
`src/clips`, `src/renderer`, `src/script-generator`, `src/distribution`, `src/analytics`, `src/pacing`,
`src/promo.ts`, `src/quality-gate`, `src/visual`, `src/audio` a teprve potom navrhni plán.
Nic nerozbíjej: `npm run check` (typecheck + testy) musí po každém kroku projít.

## KONTEXT A PROBLÉM

- Účet na Instagramu: https://www.instagram.com/offsidestore.cz/ – **videa nemají prakticky žádné
  zobrazení, sledující ani interakce.**
- Diagnóza (předpokládané příčiny, ověř je proti kódu a konfiguraci a oprav, co v nich je pravda):
  1. **Slabý začátek** – v prvních 1–2 s je logo / pomalý úvod / titulní karta místo hooku → lidé videa
     přeskočí a algoritmus je přestane ukazovat. (Pozor: úvodní karta „jako náhledovka“ z posledních
     commitů tomu pravděpodobně škodí v prvním framu videa.)
  2. **Obsah působí jako reklama** / dlouhý pomalý seriálový díl, ne jako krátký příběh s napětím.
  3. **Nekonzistence a prázdný profil** – nepravidelné postování, algoritmus nemá z čeho učit.
  4. **Špatné hashtagy a popisky** – obecné hashtagy místo témat a klíčových slov v popisku a na videu.
  5. **Technika** – formát jiný než 9:16, málo ostrý obraz, titulky nejsou vypálené/čitelné bez zvuku,
     špatná délka (ideál 7–20 s pro růst, max ~45–60 s), titulky mimo bezpečné zóny aplikace.
  6. **Žádná interakce** – nikdo neodpovídá na komentáře, chybí výzva k akci (komentář / sdílení / uložení).
  7. **Možné omezení účtu** – ověř, že publikační krok nespamuje (stejný obsah na více platforem
     zároveň s vodoznakem jiné sítě, příliš časté postování, duplicitní popisky).

## HLAVNÍ CÍL

Přestavět celý řetězec **scénář → hlas → vizuál → střih → balíček → publikace → analytika** tak, aby
primární výstup byl **krátké vertikální video (9:16, 7–25 s) optimalizované na retenci**, a aby systém
sám zjišťoval z dat, co funguje, a to opakoval. Dlouhý 8min díl 16:9 zůstává jako sekundární
(YouTube), ale **Reels/TikTok/Shorts mají jít z něj i samostatně**, ne jako oříznutý výřez.

## ÚKOLY (dělej je postupně, po každém commit-ready stav + testy)

### 1) Hook-first scénář a střih
- Do generátoru scénářů (`src/script-generator`) přidej povinnou strukturu krátkého dílu:
  **HOOK (0–1,5 s) → NAPĚTÍ/ZVRAT (do ~10 s) → PAYOFF → CTA (hlasuj/komentuj)**.
  Hook je vždy konkrétní věta nebo záběr (otázka, provokace, číslo, „co se stane když…“), nikdy logo,
  úvod ani „ahoj, tady HC Offside“.
- Generuj **5 variant hooku** na díl (různé typy: otázka, tvrzení, číslo, kontroverze, příběh), vyber
  nejsilnější podle skóre (viz bod 6) a ostatní ulož pro A/B testování.
- Odstraň / přesuň úvodní kartu a jakékoli logo/intro z prvních 2 s krátkých videí. Branding patří do
  posledních ~1,5 s nebo malý vodoznak v rohu mimo bezpečné zóny.
- Přidej **pattern interrupt** (rychlý střih, zoom, změna výrazu postavy) minimálně každé 2–3 s.
- Krátký díl: cílová délka konfigurovatelná (`config/distribution.json`), výchozí **10–20 s**,
  tvrdý strop 45 s. Přidej validaci do `src/pacing` a `src/quality-gate` (hook v prvních 1,5 s,
  střih každé ≤3 s, délka v pásmu, CTA přítomno).
- Smyčka: konec videa musí plynule navazovat na začátek (loop-friendly), protože opakované zhlédnutí
  zvyšuje retenci.

### 2) Technický formát a čitelnost
- Všechna krátká videa **1080×1920, 30 fps, H.264, AAC, CRF ~18–20**, bitrate dle doporučení
  platforem; žádný letterbox, žádné černé pruhy.
- **Vypálené titulky vždy** (většina lidí kouká bez zvuku): velké, vysoký kontrast, 1–3 slova
  (karaoke styl už existuje v `src/clips/captions.ts` – vylepši), v bezpečných zónách IG/TikTok/Shorts
  (horní ~14 %, dolní ~22 %, pravý sloupec ~12 % nechat volný).
- Hlas i hudba zmixované s ducking, loudness cíl ≈ −14 LUFS; hudba nesmí přebít hlas.
- Generuj **náhledový/cover frame** pro Reels (čitelný text, výrazná postava, mimo okraje mřížky profilu 4:5).

### 3) Obsahová strategie – co točit
- Vytvoř **katalog formátů** (rozšiř `src/story-library` a `config/story-library.json`), např.:
  „Hlasuj a rozhodni“ (cliffhanger + hlasování ve stories/komentářích), „Kolik stojí originál vs. replika“,
  „Rozbalování / co přišlo v balíku“, „Zákulisí obchodu offsidestore.cz“, „Fotbalová pravda/mýtus“,
  „Dres dne“, „Hádanka: poznáš klub podle dresu?“, „Co by se stalo kdyby…“, krátké reakce na komentáře
  diváků (důkaz, že se hlasy počítají).
- Pro každý formát: šablona hooku, ideální délka, CTA, doporučené téma popisku a klíčová slova.
- **Obchod offsidestore.cz**: integruj produktové záběry (dresy, merch) jako součást příběhu, ne jako
  holou reklamu – max. 1 produktová zmínka na video, vždy po hooku a payoffu. Přidej v konfiguraci
  seznam produktů/kolekcí (název, klub, cena, odkaz) a pravidlo rotace, aby se neopakovaly.
- Pravidlo poměru obsahu: ≥ 70 % zábava/příběh/komunita, ≤ 30 % prodejní.

### 4) Popisky, hashtagy, SEO
- Generátor popisků (`src/distribution/texts.ts`): první řádek = klíčová věta s tématem a klíčovými
  slovy (např. „fotbalové dresy“, název klubu), stručný popis, **jedna jasná CTA** (komentuj / hlasuj /
  ulož), **3–5 relevantních hashtagů** (ne 30), žádné generické „#fyp #viral“ spamy.
- Text přímo **ve videu** (titulky + úvodní textový overlay) musí obsahovat stejná klíčová slova.
- Alt text / popis obrázku pro přístupnost a SEO.
- Každá platforma má vlastní verzi textu (IG, TikTok, Shorts) – nikdy stejný popisek 1:1.

### 5) Publikační kalendář a konzistence
- Výchozí plán: **min. 4–5 krátkých videí týdně** na IG + TikTok + Shorts, 1× týdně dlouhý díl.
  Sloty v `config/distribution.json`, volitelně učící se – nejlepší hodiny podle analytiky (viz bod 6).
- Fronta s **antispam pravidly**: min. odstup mezi příspěvky, žádné duplicitní popisky, žádný vodoznak
  cizí platformy (renderuj čistá videa bez watermarku pro každou síť zvlášť).
- Přidej **Instagram publisher** (Instagram Graph API – Reels přes content publishing; za feature flag
  v `.env`, výchozí `DryRunPublisher`) a obdobně TikTok Content Posting API / YouTube Shorts.
  Žádné tajné klíče do repozitáře, jen `.env.example`.
- Zachovej schvalování před publikací a rozpočtové stropy.

### 6) Analytika a učení z dat
- Rozšiř `src/analytics` o metriky, které opravdu rozhodují: **dosah, zhlédnutí, průměrná doba sledování,
  % zhlédnutí do konce, % přeskočení v prvních 3 s, lajky/komentáře/sdílení/uložení na 1000 zhlédnutí,
  nové sledující na video, proklik do obchodu**.
- Import: ruční CSV/JSON z Instagram Insights + (volitelně) Graph API; schema v `schemas/`.
- **Skóre hooku a formátu**: ukládej, která varianta hooku, formát, délka, hodina a téma přinesly jaké
  výsledky; generátor scénářů při dalším dílu automaticky preferuje vítězné vzory (multi-armed bandit
  nebo jednoduché vážení) a občas testuje nové.
- Týdenní report v češtině (`src/reporting`): co fungovalo, co ne, 5 doporučení na další týden,
  automaticky vygenerované náměty na 10 dalších videí.
- Alarm: pokud 5 videí po sobě má < N zhlédnutí nebo > 60 % přeskočení v prvních 3 s, report
  upozorní a navrhne konkrétní změny (jiný hook, kratší délka, jiný formát).

### 7) Komunita a interakce
- Každé video končí **jednou konkrétní výzvou** (hlasuj A/B v komentáři, napiš tip, označ kamaráda).
- Modul pro **odpovědi na komentáře**: návrhy odpovědí v tónu značky + z nejlepších komentářů
  automaticky generuj krátké „reply video“ (komunitní smyčka už existuje v `src/community-events` –
  napoj ji).
- Hlasování z Instagramu (komentáře/stories ankety) importuj přes stávající `src/ingestion`.
- Přidej do dashboardu (`web/`) přehled „co dnes publikovat“, front, skóre hooků a týdenní report.

### 8) Kvalita, bezpečnost a pravidla platforem
- Dodržuj pravidla Instagramu/TikToku: žádné klamavé tvrzení o produktech (u replik jasně označ, že jde
  o repliku / neoficiální merch, pokud je to tak), žádný autorsky chráněný zvuk bez licence (jen vlastní
  hudba z `src/audio` nebo licencovaná), žádné logo klubů způsobem, který naznačuje oficiální spolupráci.
- Žádné fake zhlédnutí, boty ani nákup sledujících. Žádné automatické hromadné komentáře/follow.
- Tajné klíče pouze v `.env`; nic do gitu.

### 9) Testy a dokumentace
- Unit testy pro: validaci hooku a délky, bezpečné zóny titulků, výběr varianty hooku, generátor
  popisků/hashtagů, antispam pravidla fronty, analytiku a týdenní report.
- Aktualizuj `README.md`, `docs/MARKETING.md`, `docs/PUBLISHING.md` a `docs/ARCHITECTURE.md`
  (nový krok „Krok 16: Retenční přestavba pro krátká videa“), `.env.example` a `schemas/`.
- Přidej CLI příkazy: `shorts plan` (týdenní plán), `shorts make` (vyrob krátké video),
  `shorts report` (týdenní report), `shorts hooks` (vygeneruj a ohodnoť hooky).

## PRAVIDLA PRÁCE

1. Nejdřív krátký **plán** (co a v jakém pořadí změníš, které soubory se dotknou), pak implementace.
2. Po každém kroku: `npm run check`. Při selhání oprav, netlumi testy.
3. Neměň existující veřejná API a formáty dat bez migrace a testu; zachovej zpětnou kompatibilitu
   dlouhého 16:9 dílu.
4. Malé, čitelné commity česky (např. „Krok 16a: hook-first scénář krátkých videí“).
5. Pokud něco nejde ověřit offline (Instagram API, reálné metriky), napiš to jasně a nasimuluj to
   v testech; nevymýšlej si čísla o výkonu.
6. Na konci vypiš: co je hotové, co je za feature flagem, co musí udělat člověk ručně
   (založit Meta app, tokeny, business účet, ověřit domény) a jaké metriky sledovat prvních 14 dní.

## KRITÉRIA ÚSPĚCHU

- Každé vygenerované krátké video: hook v prvních 1,5 s, 1080×1920, vypálené čitelné titulky v bezpečných
  zónách, délka 7–25 s, jedna CTA, popisek s klíčovými slovy a 3–5 hashtagy.
- Systém umí vyrobit a naplánovat 5 videí týdně bez ručního zásahu (kromě schválení).
- Týdenní report ukazuje retenční metriky a konkrétní doporučení.
- Všechny testy a typecheck zelené.

Začni přečtením repozitáře a pošli mi plán před první úpravou.
