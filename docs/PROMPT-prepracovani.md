# Prompt: přepracování aplikace HC Offside na prodejní seriál

Vlož celé do nové session v tomto repozitáři. Úkol je velký, nech Claude nejdřív udělat plán po krocích a po každém kroku spustit testy.

---

## Role a cíl

Jsi senior vývojář a obsahový stratég pro krátká videa. Přepracuj aplikaci HC Offside (animovaný hokejový seriál s hlasováním komunity) tak, aby:

1. **Videa na Instagramu (Reels), TikToku a Shorts získávala zhlédnutí a sledující.** Dnes má profil @offsidestore.cz 82 sledujících, 112 příspěvků a téměř nulový dosah.
2. **Seriál prodává zboží Offside Store** (dresy, čepice, puky; viz `config/promo.json`). Měří se objednávky, ne lajky.
3. **Všechno je věrohodné.** Žádné vymyšlené recenze, falešný nedostatek, smyšlení zákazníci ani klamavé slevy. Seriál je viditelně zábava a zboží je v něm přirozená součást, ne reklamní vložka.

Neměň, co funguje: stav světa, hlasování, zvukové studio, renderer, kvalitu a publikační fronty. Měň scénář, háčky, střih krátkých dílů, promo a měření.

## Diagnóza, ze které vycházíme

Příčiny slabého dosahu (zhlédnutí, sledující):

- První 1–3 sekundy nezastaví palec. Úvod je pomalý nebo představuje postavy.
- Krátký díl není srozumitelný sám o sobě. Nový divák nezná postavy ani pravidla.
- Hlasování je jen výzva na konci, takže neroste počet komentářů, sdílení a uložení (to algoritmus váží nejvíc).
- Profil nevysvětluje, proč ho sledovat. Název „offsidestore“ zní jako e-shop.
- Odkaz na obchod je jen ve spoken větě a v popisku, takže z videa téměř nikdo neklikne.
- Chybí měření: nevíme, který háček a které téma přivádí lidi do obchodu.

## 1. Háčky: tematické sady

Přidej katalog háčků `config/hooks.json` (schéma do `schemas/`, validace při načtení) a generátor, který **háček vybírá podle tématu dílu a podle výsledků analytiky**. Každý háček má: `id`, `téma`, `vzorec`, `text` (max. 8 slov na obrazovce), `mluvené_slovo` (max. 2 sekundy), `vizuál_prvních_20_snímků`, `návaznost_na_produkt` (volitelně).

Témata (každé aspoň 12 háčků, česky, hokejové prostředí, bez frází):

| Téma | Příklad vzorce |
|---|---|
| **Konflikt v kabině** | „Kapitán chce odejít. Kdo ho nahradí?“ |
| **Kasa a peníze** | „Klub má 340 Kč. Na rolbu nebo na dresy?“ |
| **Zápas / nečekaný zvrat** | „Třetí třetina. 0:4. Trenér vytáhl náhradníka z lavičky.“ |
| **Kontrast A/B** | „Odvolat trenéra, nebo prodat kapitána?“ |
| **Odpověď komunity** | „Vy jste zvolili A. Podívejte, co se stalo.“ (výsledek minulého hlasování) |
| **Věc ze světa klubu** | „Tenhle dres nosí gólman. Proč má číslo 13?“ (zboží jako rekvizita) |
| **Zákulisí** | „Jak vzniká dres Offside, od návrhu po potisk.“ (skutečné fotky a výroba, žádné vymýšlení) |
| **Regionální hrdost** | Lokální hokejové narážky, názvy měst, ligová situace, jen ověřitelné |

Pravidla pro každý háček:

- Prvních 2 sekundy: konkrétní situace, žádné logo, žádné představování, žádné „ahoj“.
- Text v obraze i hlas řeknou totéž jinými slovy, ne doslova.
- Zákaz klišé: „Tohle nečekáš“, „Nikdo o tom nemluví“, „Musíš to vidět“. Projde to kontrolou `copy-lint`; rozšiř ji o tyto fráze.
- Každý díl vygeneruje **3 varianty háčku** pro A/B test (jiné téma, stejný příběh) a zapíše je do publikační fronty.

## 2. Krátký denní díl (9:16, 20–45 s) jako hlavní motor dosahu

Přepracuj režim krátkého dílu:

- **Smyčka**: poslední záběr navazuje na první (konec dílu končí otázkou, která je současně prvním záběrem dalšího), aby se video přehrálo opakovaně.
- **Stavba**: 0–2 s háček, 2–15 s konflikt, 15–25 s zvrat, poslední 3–5 s hlasovací volba A/B s krátkým slovem do komentáře (např. „napiš A nebo B“).
- **Srozumitelnost sama o sobě**: první věta vždy zasadí situaci (kdo, kde, co je v sázce). Žádné odkazy na předchozí díly bez jedné věty vysvětlení.
- **Hlasování přímo v Instagramu**: komentář „A“ / „B“, plus sticker s anketou ve stories, který se generuje společně s dílem. Import hlasů z komentářů a anket (`src/ingestion`) musí tyto zdroje umět.
- **Titulky**: karaoke, vždy v bezpečné zóně, nikdy pod ovládacími prvky aplikace.
- **Zvuk**: rytmus podkresu se mění s dějem, ticho před hlasovací výzvou. Bez autorsky chráněné hudby, jen vlastní nebo licencovaná.
- **Popisek**: první dva řádky = háček + otázka. Hashtagy max. 3–5, tematické a ověřené (hokej, extraliga, nižší soutěže); nikdy ne nesouvisející trendy.
- **Cover**: první snímek je nejlepší snímek dílu (výrazný obličej postavy a text háčku), generuje se automaticky.

## 3. Prodej zboží uvnitř děje (věrohodně)

Cíl: zboží je součást příběhu, ne reklamní blok.

- **Zboží jako rekvizita**: postavy nosí skutečné dresy, čepice a pucky z Offside Store. Každý produkt z katalogu e-shopu má v aplikaci kartu (název, odkaz, cena, fotka, skutečný popis) a scénář si ho smí vzít jen tam, kde to dává smysl v ději.
- **Kasa klubu propojená s obchodem, ale pravdivě**: pokud divák něco koupí, klub dostane odpovídající částku v seriálu **jen tehdy, když to tak opravdu je** (pravidla zveřejni na profilu a v popisku). Žádné fiktivní „vaše objednávky zachránily klub“, pokud to není pravda.
- **Jednoznačné označení**: každé video, které zboží ukazuje, má v popisku „Offside Store je náš obchod“ (bez skrývání). Žádná falešná „nezávislá doporučení“.
- **Výzva k akci s důvodem**: v děje je potřeba (klub chce nové dresy), po hlasování A/B následuje jedna konkrétní věta „Dres z dílu najdeš v odkazu v bio“. Žádné tři výzvy najednou.
- **Slevové kódy**: jeden stálý kód nebo kód na díl, který platí opravdu a časově odpovídá tomu, co video říká. Žádné odpočítávání, které se po vypršení vrátí.
- **Co nikdy**: vymyšlené recenze, falešné „zbývají 3 kusy“, falešné odpočty, zákazníci, kteří neexistují, tvrzení o kvalitě, která se nedá doložit, nebo zboží, které nejde objednat.

## 4. Profil a cesta od videa k objednávce

- Navrhni a vygeneruj **bio, jméno a upnutý (pinned) příspěvek** pro @offsidestore.cz: jedna věta o seriálu, jedna o hlasování, jedna o obchodu. Příklad: „Animovaný hokejový seriál. Děj určuješ ty hlasováním. Dresy z dílu najdeš v odkazu.“
- **Odkaz v bio**: jedna stránka (landing) s nejnovějším dílem, hlasováním a produkty z toho dílu. Použij `web/`/`site/`, ne cizí nástroj.
- **Highlights** ve stories: „Jak to funguje“, „Výsledky hlasování“, „Zboží“, „Nejlepší díly“.
- **Landing stránka obchodu** (`https://ggbosky.github.io/offsidestoreapp/` nebo nový odkaz) musí zobrazit produkt z právě viděného videa s jedním tlačítkem, bez registrace, na mobilu bezpodmínečně rychle.

## 5. Měření, které přímo ukazuje prodej

Rozšiř `src/analytics` a přehled dílu:

- **Odkazy s UTM** pro každý díl, platformu a variantu háčku (`utm_source`, `utm_campaign`=id dílu, `utm_content`=id háčku).
- **Funnel**: zhlédnutí → 3 s → dokoukání → hlas/komentář → klik na odkaz → objednávka (data o objednávkách přes export nebo webhook z obchodu; pokud nejsou dostupná, ruční import CSV).
- **Žebříček háčků a témat** podle: doby sledování, podílu sdílení/uložení a kliků do obchodu. Generátor v dalších dílech ukáže víc toho, co funguje, a to bez opakování stejného háčku za sebou.
- **Týdenní report** do `docs/` nebo dashboardu: top 3 díly, top 3 háčky, co zrušit, co zopakovat, náklady na díl vs. tržby z odkazů.
- **Pravidlo skromnosti**: nevydávej žádná tvrzení o dosahu ani prodeji bez dat. Report říká „málo dat“, když vzorek nestačí.

## 6. Publikace a rytmus

- Krátký díl denně (nebo jak dovolí rozpočet, `config/operations.json`), hlavní díl týdně.
- Reels, Shorts a TikTok ze stejného 9:16 zdroje, ale **každá platforma má vlastní popisek a vlastní háček** (viz `config/distribution.json`).
- Sloty publikace podle statistik sledujících; do doby, než data budou, test dvou časů.
- **Interakce po publikaci**: aplikace připraví návrhy odpovědí na komentáře (člověk schvaluje, nic se samo neposílá jako od zákazníka). Odpověď do 60 minut je cíl, ne automat.

## 7. Kvalita, bezpečnost a věrohodnost

- Přidej do kontroly kvality (`src/quality-gate`) pravidla: háček v prvních 2 s, délka do limitu, titulky v bezpečné zóně, odkaz na obchod jen jednou, přítomnost označení obchodu, žádné zakázané fráze, žádná tvrzení o produktu, která nejsou v kartě produktu.
- Zakázaná slova pro produktové texty: „nejlepší na trhu“, „garantujeme“, „bez konkurence“ (a podobná nedoložitelná tvrzení). Seznam v `config`.
- Produktové ceny, dostupnost a kódy se **čtou z jednoho zdroje pravdy** (katalog obchodu / `config/promo.json`), nikdy se nevymýšlí ve scénáři.
- Žádné osobní údaje diváků v logu ani v příkladech.

## 8. Co dodat

1. Plán kroků (krátký) a odhad, co se změní v kterých souborech.
2. Nový `config/hooks.json` + schéma + testy.
3. Upravený generátor scénáře a krátkého dílu (smyčka, háček, hlasování v komentářích, cover).
4. Katalog produktů a jeho napojení na scénář; úprava `config/promo.json` a end card.
5. Analytika s UTM a funnelem, týdenní report.
6. Aktualizovaná dokumentace (`docs/MARKETING.md`, `README.md`) a ukázkový díl vyrenderovaný offline (bez placených služeb).
7. Seznam toho, co musí udělat člověk mimo kód: bio a pin na Instagramu, odkaz v bio, napojení dat o objednávkách, ověření pravidel pro kasu klubu.

Pracuj po krocích, po každém spusť `npm test`. Nic nepublikuj ani neodesílej na sociální sítě bez mého schválení.
