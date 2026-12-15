# Vizuální knihovna

Obrázky pozadí a postav pro střižnu (`npm run cli -- video`). Složku lze přesunout proměnnou `VISUAL_ASSETS_DIR`.
**Nic tu být nemusí** – co chybí, nakreslí aplikace sama (vestavěná kresba v `src/visual/art/`: ručně navržené postavy
seriálu se všemi osmi výrazy a pět lokací; nové postavy a lokace dostanou obecnou kresbu z palety v datech),
takže video vypadá dobře hned. Soubor v této složce má vždy přednost před vestavěnou kresbou.
S `OPENAI_API_KEY` se chybějící obrázky vygenerují a uloží sem.

```
assets/
├── backgrounds/
│   ├── zimni-stadion.png            # pozadí lokace (id z data/seed/world.json), 16:9, ideálně 1920×1080 a víc
│   ├── zimni-stadion--night.png     # volitelná varianta pro denní dobu: morning | day | evening | night
│   └── …
└── characters/
    ├── trener-bohous/               # id postavy z data/seed/characters.json
    │   ├── neutral.png              # celá postava, PRŮHLEDNÉ pozadí, nohy u spodního okraje
    │   ├── talking.png              # mluví (použije se, když postava právě mluví)
    │   ├── surprised.png            # překvapený
    │   ├── tired.png                # unavený
    │   └── happy.png, angry.png, worried.png, sad.png   # volitelné
    └── …
```

Pravidla:

- Formát PNG (postavy s alfa kanálem) nebo JPG (pozadí). Poměr stran postavy zhruba 2 : 3 (např. 1024×1536).
- Chybějící výraz se nahradí nejbližším existujícím (`talking → happy → neutral`, `sad → tired → neutral`, `worried → surprised → neutral` …),
  stačí tedy začít jen s `neutral.png` (a `talking.png`).
- Jiné cesty lze nastavit v datech: `world.locations[].visual.background` / `variants`
  a `characters[].visual.expressions` (relativně k této složce).
- Pro konzistenci postav používej pro všechny výrazy stejný obrázek jako základ (stejné oblečení, proporce a styl).
