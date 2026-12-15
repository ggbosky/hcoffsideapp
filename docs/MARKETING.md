# Marketing a střih pro sledovanost

Pravidla, podle kterých aplikace skládá střih, háčky, popisky a výzvy. Vycházejí z marketingových skills
(sada `marketingskills`, MIT, Corey Haines: části `social/short-form-video`, `video/edit-anatomy`, `copywriting/ai-tells`)
a jsou přeložená do konkrétních míst v kódu. Skripty z té sady se v projektu nespouští, používá se jen text jako příručka.

## 1. Háček (první dvě vteřiny)

| Místo | Co se děje | Kde v kódu |
|---|---|---|
| Úvod dílu | Vypravěč řekne jen háček (jedna věta příběhu) a číslo dílu, název je na kartě. Do scény se jde za pár vteřin. | `config/audio.json › narration`, `src/audio/studio.ts` |
| Studený začátek | Každý hlavní díl začíná scénou s největším napětím, až potom běží seriálový úvod. | `src/script-generator` (`hook`, cold open) |
| Klip „zvrat“ | Háček dílu, jinak konkrétní hláška ("Plán šel do kytek."), ne fráze ("Tohle nikdo nečekal!"). | `src/clips/captions.ts` |
| Klip „vtip“ | Citát z dialogu přímo v obraze. | `src/clips/captions.ts` |
| Klip „hlasování“ | Kontrastní háček "A, nebo B? Rozhoduješ ty." a jasný pokyn, co udělat. | `src/clips/captions.ts` |

Vzorce háčků použité v příručce: kontrast (A, nebo B), příběh (co se stalo), zvědavost (konkrétní detail). Obecné "Nikdo o tom nemluví" se nepoužívá.

## 2. Rozbor střihu (beat sheet)

Střih dílu je zapsaný jako pravidla, ne jako seznam rozhodnutí. Podpisové tahy:

1. **Tvrdý střih, na každé větě jiná velikost záběru.** Střídají se plný záběr, polodetail a detail mluvčího (`src/visual/plan.ts`).
2. **Najetí na pointu.** Při delší replice kamera po `camera.punchInGapSec` vteřinách přitlačí o `camera.punchInZoom` (výchozí 1,14), aby obraz nestál.
3. **Titulky jako u krátkých videí.** Velké tučné bílé písmo s tlustým obrysem u spodku, jméno mluvčího v jeho barvě, bez krabice.
4. **Zvuk drží tempo.** Přechody mají efekt (švih), pod scénami běží podkres, hlasování má cinknutí, před výzvou je krátké ticho (`src/audio/sound-design.ts`).
5. **Tempo: rychlý začátek, klidné tělo, rychlý konec.** Úvod je krátký, scény mají nejméně 1,5 s na záběr, závěr je výzva s end screenem.

Při rozboru cizího střihu se kopíruje gramatika střihu (rytmus, styl titulků, pohyb), nikdy cizí scénář, záběry ani hudba.

## 3. Texty bez strojových frází

Kontrola `copy.tells` v kvalitě dílu (`src/publisher/copy-lint.ts`) hlásí:

- dlouhá pomlčka (—),
- "Nejde o X, ale o Y" a podobná popření s "pravým" vysvětlením,
- trojitý výčet "Žádné X, žádné Y, žádné Z",
- otázky na souhlas ("Souhlasíte?") místo výzvy k akci,
- "Nezapomeňte lajknout", reklamní klišé ("nenechte si ujít", "revoluční", "zažijte"),
- stohované vykřičníky.

Varování neblokuje publikaci, jen upozorní v přehledu dílu.

## 4. Popis a příspěvky

- **První dva řádky popisu videa** vidí divák před "Zobrazit více": háček dílu a výzva k hlasování.
- Pak anotace, výsledek hlasování, kasa, kapitoly, a znovu volba A / B.
- **Příspěvek na sítě** začíná háčkem, ne emoji. Výzva je jedna a konkrétní: napsat volbu do komentářů.
- **Názvy videí**: čtyři varianty (šablona, "Název (Seriál #n)", "Háček: název", "Háček | Seriál #n") pro A/B test.

## 5. Kde to ladit

| Co | Soubor |
|---|---|
| Úvod a výzva vypravěče | `config/audio.json` |
| Titulky, kamera | `config/visual.json` |
| Hashtagy, délka popisků klipů | `config/clips.json`, `config/publish.json` |
| Háčky klipů a popisky | `src/clips/captions.ts` |
| Popis videa, příspěvky, názvy | `src/publisher/metadata.ts` |
