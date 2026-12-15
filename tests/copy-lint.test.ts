import { describe, expect, it } from "vitest";
import { findAiTells } from "../src/publisher/copy-lint";
import { clipCaption } from "../src/clips/captions";

describe("kontrola textů na strojové fráze", () => {
  it("najde dlouhou pomlčku, popření + vysvětlení, výčet „žádné“ a klišé", () => {
    expect(findAiTells("Klub — poslední naděje").map((t) => t.rule)).toEqual(["dlouhá pomlčka (—)"]);
    expect(findAiTells("Nejde o hokej, ale o přátelství.")).toHaveLength(1);
    expect(findAiTells("Žádné slevy, žádné výmluvy, žádný ledový zázrak.")).toHaveLength(1);
    expect(findAiTells("Nenechte si ujít revoluční zápas!!").map((t) => t.rule)).toEqual(["reklamní klišé", "stohované vykřičníky"]);
  });

  it("běžná čeština a háčky dílů projdou", () => {
    for (const ok of ["Malý hokejový klub, prázdná kasa a bohatý rival. A o všem rozhodujete vy.", "Plán šel do kytek.", "A, nebo B? Rozhoduješ ty.", "Led taje a rolba stojí."]) {
      expect(findAiTells(ok), ok).toEqual([]);
    }
  });

  it("texty klipů, které generuje aplikace, jsou čisté", () => {
    const episode = { episodeNumber: 3, title: "Rolba na prodej", hook: undefined, nextVote: { question: "Koupit rolbu?", options: [{ id: "A", label: "Ano", cost: 10 }, { id: "B", label: "Ne", cost: 0 }] } } as never;
    for (const kind of ["humor", "twist", "vote"] as const) {
      const c = clipCaption({ kind, quote: { speaker: "Dáša", text: "Led taje?! To snad ne!" }, episode, seriesTitle: "HC Offside", sceneSummary: "Šatna řeší, kdo zaplatí rolbu.", voteUrl: null, config: { captionMaxChars: 300, hashtags: ["#hokej"] } as never });
      expect(findAiTells(`${c.title}\n${c.hook}\n${c.caption}`), kind).toEqual([]);
      expect(c.caption).not.toMatch(/\p{Extended_Pictographic}/u);
    }
  });
});
