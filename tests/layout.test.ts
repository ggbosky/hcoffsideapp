import { describe, expect, it } from "vitest";
import { loadVisualConfig } from "../src/visual/config";
import {
  ASPECT_RATIOS,
  buildEpisodeVisualPlan,
  captionBox,
  computeLayout,
  drawOpsBoxes,
  faceBox,
  fitFigure,
  fullBoardOps,
  insideBox,
  intersects,
  measureCornerBoard,
  slotWidth,
  spriteWidth,
  stageSlots,
  subtitleBox,
  type AspectRatio,
  type Box,
  type FrameLayout,
} from "../src/visual";
import { createTestApp } from "./helpers";

/*
 * Rozložení scény a bezpečné zóny pro oba poměry stran (krok 9):
 *  - obličeje postav jsou vždy v bezpečné zóně a nezasahují do titulků, tabulí ani popisku,
 *  - titulky, tabule a výzva k hlasování se vejdou do bezpečné zóny (v 9:16 mimo rozhraní platforem),
 *  - 16:9 zachovává osvědčené rozložení hlavního dílu.
 */

const config = loadVisualConfig("config/visual.json");
const reserved = (l: FrameLayout, id: string) => l.reserved.find((r) => r.id === id)!.box;
const tone = { tone: () => "#fff" };
const LONG = "Tohle je opravdu hodně dlouhá věta, která se musí zalomit do více řádků a nesmí přetéct";

const framings = [
  { name: "celek", base: (l: FrameLayout) => l.stage.heights.wide, anchor: "ground" as const },
  { name: "polocelek", base: (l: FrameLayout) => l.stage.heights.medium, anchor: "ground" as const },
  { name: "detail", base: (l: FrameLayout) => l.stage.heights.closeUp, anchor: "bust" as const },
];

describe("layout: profily a zóny", () => {
  it("profily 16:9 (1920×1080) a 9:16 (1080×1920) a rozložení 16:9 beze změny proti dřívějšku", () => {
    expect(config.profiles["16:9"]).toMatchObject({ width: 1920, height: 1080 });
    expect(config.profiles["9:16"]).toMatchObject({ width: 1080, height: 1920, previewWidth: 540, previewHeight: 960 });

    const l = computeLayout("16:9", config);
    expect(l.ratio).toBeCloseTo(16 / 9);
    expect(l.platformUi).toEqual([]);
    expect(l.subtitle).toMatchObject({ bottom: 0.95, centerX: 0.5, maxWidth: 0.92, fontSize: config.subtitles.fontSize, maxCharsPerLine: config.subtitles.maxCharsPerLine });
    expect(l.caption).toMatchObject({ x: 0.03, y: 0.045, fontSize: 0.03 });
    expect(l.corner).toMatchObject({ x: 0.65, y: 0.045, width: 0.32 });
    expect(stageSlots(l, 1)).toEqual([0.5]);
    expect(stageSlots(l, 2)).toEqual([0.3, 0.7]);
    expect(stageSlots(l, 3)).toEqual([0.2, 0.5, 0.8]);
    expect(l.stage).toMatchObject({ groundY: 0.97, bustTop: 0.08, heights: { wide: 0.5, medium: 0.72, closeUp: 1.15 } });

    const v = computeLayout("9:16", config);
    expect(v.ratio).toBeCloseTo(9 / 16);
    expect(v.subtitle.maxCharsPerLine).toBe(24); // krok 11: větší titulky na mobilu;
    expect(v.platformUi.map((p) => p.id)).toEqual(["top", "right", "bottom"]);
  });

  for (const aspect of ASPECT_RATIOS) {
    it(`${aspect}: vyhrazená místa pro popisek, tabule a titulky leží v bezpečné zóně a mimo rozhraní platforem`, () => {
      const l = computeLayout(aspect, config);
      for (const r of l.reserved) {
        expect(insideBox(r.box, l.safe), `${r.id} v bezpečné zóně`).toBe(true);
        for (const p of l.platformUi) expect(intersects(r.box, p.box), `${r.id} × ${p.id}`).toBe(false);
      }
      // Tabule a titulky se navzájem nepřekrývají.
      expect(intersects(reserved(l, "boards"), reserved(l, "subtitles"))).toBe(false);
      expect(intersects(reserved(l, "caption"), reserved(l, "subtitles"))).toBe(false);
      if (aspect === "9:16") {
        // Na výšku je pás informací (popisek, tabule) nad postavami a titulky pod nimi.
        expect(reserved(l, "caption").y1).toBeLessThanOrEqual(reserved(l, "boards").y0 + 0.001);
        expect(reserved(l, "boards").y1).toBeLessThan(reserved(l, "subtitles").y0);
      }
    });

    it(`${aspect}: obličeje 1–4 postav ve všech záběrech v bezpečné zóně, mimo titulky/tabule/popisek a bez vzájemného překryvu`, () => {
      const l = computeLayout(aspect, config);
      for (const fr of framings) {
        for (const count of [1, 2, 3, 4]) {
          const n = fr.anchor === "bust" ? 1 : count;
          for (const scale of [0.8, 1, 1.08, 1.25]) {
            for (const speakingIdx of [-1, 0, n - 1]) {
              const slot = fr.anchor === "bust" ? l.stage.faceX1 - l.stage.faceX0 : slotWidth(l, n);
              const xs = fr.anchor === "bust" ? [l.stage.centerX] : stageSlots(l, n);
              const figs = xs.map((x, i) => fitFigure(l, { x, height: fr.base(l) * scale * (i === speakingIdx ? config.characters.speakerScale : 1), anchor: fr.anchor }, slot));
              const faces = figs.map((f) => faceBox(l, f));
              const label = `${aspect} ${fr.name} ×${n} scale ${scale}`;
              faces.forEach((face, i) => {
                expect(insideBox(face, l.safe), `${label}: obličej ${i} v bezpečné zóně ${JSON.stringify(face)}`).toBe(true);
                for (const r of l.reserved) expect(intersects(face, r.box), `${label}: obličej ${i} × ${r.id}`).toBe(false);
                for (const p of l.platformUi) expect(intersects(face, p.box), `${label}: obličej ${i} × ${p.id}`).toBe(false);
                if (i > 0) expect(intersects(face, faces[i - 1]!), `${label}: obličeje ${i - 1}/${i}`).toBe(false);
              });
              for (const f of figs) {
                // Postava je vidět (střed v obraze) a na výšku je obličej dost velký, aby byl čitelný.
                expect(f.x).toBeGreaterThan(0);
                expect(f.x).toBeLessThan(1);
                expect(spriteWidth(l, f.height)).toBeGreaterThan(0.1);
              }
            }
          }
        }
      }
    });

    it(`${aspect}: přes rameno – postava v popředí i naproti mají obličej v bezpečné zóně`, () => {
      const l = computeLayout(aspect, config);
      const slot = slotWidth(l, 2);
      const back = fitFigure(l, { x: 0.66, height: l.stage.heights.medium * config.characters.speakerScale, anchor: "ground" }, slot * 2);
      const front = fitFigure(l, { x: l.stage.otsFrontX, height: l.stage.heights.closeUp, anchor: "bust" }, slot * 2);
      for (const f of [back, front]) {
        const face = faceBox(l, f);
        expect(insideBox(face, l.safe)).toBe(true);
        for (const r of l.reserved) expect(intersects(face, r.box)).toBe(false);
      }
    });

    it(`${aspect}: titulky, popisek, informační tabule a výzva k hlasování se vejdou do vyhrazených míst`, () => {
      const l = computeLayout(aspect, config);
      const chars = l.subtitle.maxCharsPerLine;
      const longest = Array.from({ length: l.subtitle.maxLines }, () => "Ž".repeat(chars));
      const sub = subtitleBox(l, longest, "Vypravěč Zdeněk");
      expect(insideBox(sub, reserved(l, "subtitles")), `titulky ${JSON.stringify(sub)}`).toBe(true);
      expect(insideBox(sub, l.safe)).toBe(true);

      const cap = captionBox(l, `Zimní stadion a hospoda U Zlatého puku · ${LONG}`);
      expect(insideBox(cap.box, reserved(l, "caption"))).toBe(true);
      expect(cap.text.endsWith("…")).toBe(true);

      const board = measureCornerBoard(l, {
        title: "Komunita rozhodla",
        rows: [
          { label: `A: ${LONG}`, tone: "accent" },
          { label: "Nouzově: levnější varianta", value: "⚠", tone: "warn" },
          { label: "Z kasy zaplaceno", value: "120 / 150 puků", tone: "muted" },
          { label: LONG, tone: "muted" },
        ],
      });
      expect(insideBox(board.box, reserved(l, "boards")), `tabule ${JSON.stringify(board.box)}`).toBe(true);
      expect(board.rows.length).toBeGreaterThan(0);

      const vote = (options: number) =>
        fullBoardOps(
          l,
          {
            kind: "vote",
            title: "Jak to bude dál? Rozhodněte!",
            subtitle: `Co udělá klub s penězi z dobročinného zápasu? ${LONG}`,
            rows: Array.from({ length: options }, (_, i) => ({ label: `${"ABCD"[i]}  ${LONG}`, value: "1500 puků", tone: "accent" as const })),
          },
          tone,
        );
      const title = fullBoardOps(l, { kind: "title", title: "HC Offside – hokejový seriál podle fanoušků", subtitle: "Díl 12", rows: [{ label: LONG }, { label: `${LONG}. ${LONG}` }] }, tone);
      for (const [name, ops] of [["title", title], ["vote2", vote(2)], ["vote3", vote(3)], ["vote4", vote(4)]] as const) {
        for (const b of drawOpsBoxes(l, ops)) {
          expect(insideBox(b, l.safe), `${aspect} ${name}: ${JSON.stringify(b)} v bezpečné zóně`).toBe(true);
          // Úvod i výzvu provází komentář vypravěče v titulcích – tabule je nesmí zakrýt.
          expect(intersects(b, reserved(l, "subtitles")), `${aspect} ${name}: ${JSON.stringify(b)} × titulky`).toBe(false);
        }
      }
      // Karty voleb se nepřekrývají.
      const cards = vote(4).rects.map((r) => r.box);
      cards.slice(1).forEach((c, i) => expect(intersects(c, cards[i]!)).toBe(false));
    });
  }
});

describe("layout: vizuální plán dílu v obou poměrech stran", () => {
  it("stejný díl → plán 16:9 i 9:16; obličeje ve všech stavech v bezpečné zóně a titulky zalomené podle formátu", async () => {
    const { app } = await createTestApp();
    await app.closeRoundAndGenerate();
    const ep = await app.generateEpisodeAudio("ep-001");
    const { world, characters } = await app.snapshot();

    const plans = new Map<AspectRatio, ReturnType<typeof buildEpisodeVisualPlan>>();
    for (const aspect of ASPECT_RATIOS) {
      const plan = buildEpisodeVisualPlan({ episode: ep, world, characters, config: app.config.visual, aspect });
      plans.set(aspect, plan);
      const l = computeLayout(aspect, app.config.visual);
      expect(plan.aspect).toBe(aspect);
      let checked = 0;
      for (const seg of plan.segments) {
        for (const state of seg.states) {
          for (const c of state.characters) {
            const face: Box = faceBox(l, c);
            expect(insideBox(face, l.safe), `${aspect} ${state.id} ${c.characterId}`).toBe(true);
            expect(intersects(face, reserved(l, "subtitles")), `${aspect} ${state.id} ${c.characterId} × titulky`).toBe(false);
            checked++;
          }
        }
        for (const cue of seg.subtitles) {
          for (const line of cue.lines) expect(line.length).toBeLessThanOrEqual(l.subtitle.maxCharsPerLine);
          expect(insideBox(subtitleBox(l, cue.lines, cue.speaker), l.safe)).toBe(true);
        }
      }
      expect(checked).toBeGreaterThan(10);
    }
    // Časování a obsah jsou stejné – liší se jen rozložení.
    const [a, b] = [plans.get("16:9")!, plans.get("9:16")!];
    expect(b.segments.map((s) => [s.id, s.startTimeSeconds, s.endTimeSeconds])).toEqual(a.segments.map((s) => [s.id, s.startTimeSeconds, s.endTimeSeconds]));
    expect(b.segments.flatMap((s) => s.states.map((st) => st.characters.map((c) => c.characterId)))).toEqual(a.segments.flatMap((s) => s.states.map((st) => st.characters.map((c) => c.characterId))));
    // Na výšku jsou řádky titulků kratší → víc titulků.
    const cues = (p: typeof a) => p.segments.reduce((n, s) => n + s.subtitles.length, 0);
    expect(cues(b)).toBeGreaterThanOrEqual(cues(a));
  });
});
