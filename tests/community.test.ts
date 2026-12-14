import { beforeAll, describe, expect, it } from "vitest";
import {
  buildCommunityBriefs,
  checkCommunityIncorporation,
  closeCommunityPoll,
  createCommunityEvent,
  eventsForEpisode,
  moderateCommunityEvent,
  refreshCommunity,
  slugify,
  suggestPollOption,
  voteCommunityPoll,
  type CommunityCtx,
} from "../src/community-events";
import type { Character, CommunityState, EpisodeScript, WorldState } from "../src/domain";
import { buildUserPrompt } from "../src/script-generator/prompt";
import { pickFromLibrary, pickIds, recordLibraryUsage } from "../src/story-library";
import { evaluateRound } from "../src/voting";
import { createTestApp, SEED_ROUND, T0 } from "./helpers";

const EMPTY: CommunityState = { events: [], libraryUsage: [] };
const at = (h: number) => new Date(T0 + h * 3_600_000).toISOString();

describe("komunitní události – engine (čisté funkce)", () => {
  let ctx: CommunityCtx;
  let app: Awaited<ReturnType<typeof createTestApp>>["app"];
  beforeAll(async () => {
    ({ app } = await createTestApp());
    const s = await app.snapshot();
    ctx = { world: s.world, characters: s.characters as Character[], cfg: app.config.community, now: at(0) };
  });

  const poll = (state = EMPTY, extra: Partial<Parameters<typeof createCommunityEvent>[1]> = {}) =>
    createCommunityEvent(
      state,
      {
        kind: "detail_vote",
        title: "Nápis na nové dresy",
        poll: { question: "Co bude na dresech?", options: [{ label: "Za Boženu!" }, { label: "Led je náš" }, { label: "Offside navždy" }] },
        ...extra,
      },
      ctx,
    );

  it("slug: bez diakritiky, nejvýš 32 znaků, vždy celá slova", () => {
    expect(slugify("Nápis na dres!")).toBe("napis-na-dres");
    expect(slugify("Maskot by měl mít vlastní fanklub")).toBe("maskot-by-mel-mit-vlastni");
    expect(slugify("???")).toBe("udalost");
  });

  it("hlasování o detailu: hlasy, duplicita, návrh diváka, uzavření s výsledkem", () => {
    let { state, event } = poll();
    expect(event).toMatchObject({ id: "ce-1-napis-na-nove-dresy", status: "open", poll: { field: "text", minVotes: 3, allowSuggestions: true } });
    expect(event.poll!.options.map((o) => o.id)).toEqual(["o1", "o2", "o3"]);

    const s1 = suggestPollOption(state, event.id, { by: "zuzka", label: "Puk a pivo" }, ctx);
    expect(s1.optionId).toBe("o4");
    state = s1.state;
    expect(() => suggestPollOption(state, event.id, { by: "x", label: "puk a PIVO" }, ctx)).toThrow(/už v hlasování je/);

    state = voteCommunityPoll(state, event.id, { voterId: "a", optionId: "o1" }, at(1));
    state = voteCommunityPoll(state, event.id, { voterId: "b", optionId: "o4" }, at(1));
    expect(() => voteCommunityPoll(state, event.id, { voterId: "a", optionId: "o2" }, at(1))).toThrow(/už v tomto hlasování hlasoval/);
    // Pod minimem hlasů se uzavřít nedá (jen s force) …
    expect(() => closeCommunityPoll(state, event.id, at(2))).toThrow(/2 z potřebných 3/);
    state = voteCommunityPoll(state, event.id, { voterId: "c", optionId: "o4" }, at(1));
    state = closeCommunityPoll(state, event.id, at(2));
    const closed = state.events[0]!;
    expect(closed.status).toBe("approved");
    expect(closed.result).toMatchObject({ value: "Puk a pivo", detail: "2 z 3 hlasů (67 %)" });
    expect(() => voteCommunityPoll(state, event.id, { voterId: "d", optionId: "o1" }, at(3))).toThrow(/neběží/);
  });

  it("remíza → dřív přidaná možnost; po termínu bez hlasů událost vyprší", () => {
    let { state, event } = poll(EMPTY, { poll: { question: "?", options: [{ label: "A" }, { label: "B" }], minVotes: 2 } });
    state = voteCommunityPoll(state, event.id, { voterId: "x", optionId: "o2" }, at(1));
    state = voteCommunityPoll(state, event.id, { voterId: "y", optionId: "o1" }, at(1));
    expect(closeCommunityPoll(state, event.id, at(2)).events[0]!.result?.value).toBe("A");

    const empty = poll();
    const later = refreshCommunity(empty.state, { world: ctx.world, rounds: [], now: at(100) });
    expect(later.changed).toEqual([empty.event.id]);
    expect(later.state.events[0]!.status).toBe("expired");
  });

  it("výběr postavy: možnosti se ověří proti seznamu postav (ID, jméno i přezdívka)", () => {
    const { event } = createCommunityEvent(
      EMPTY,
      { kind: "detail_vote", title: "Kdo vede kabinu", poll: { question: "Kdo?", field: "character", options: [{ value: "Dáša" }, { value: "brankar-ivan" }] } },
      ctx,
    );
    expect(event.poll!.options.map((o) => [o.label, o.value])).toEqual([
      ["Dagmar Veselá", "kapitanka-dasa"],
      ["Ivan Novotný", "brankar-ivan"],
    ]);
    expect(event.poll!.allowSuggestions).toBe(false);
    expect(() =>
      createCommunityEvent(EMPTY, { kind: "detail_vote", title: "x", poll: { question: "?", field: "character", options: [{ value: "Gretzky" }, { value: "Dáša" }] } }, ctx),
    ).toThrow(/Gretzky/);
  });

  it("nápad diváka čeká na schválení; zamítnout použitý nejde; limit návrhů na diváka", () => {
    const idea = (state: CommunityState, title: string) =>
      createCommunityEvent(state, { kind: "idea", title, source: { type: "viewer", by: "pepa" } }, ctx);
    let { state, event } = idea(EMPTY, "Maskot dostane vlastní fanklub");
    expect(event.status).toBe("proposed");
    expect(eventsForEpisode(state, 2, 5)).toHaveLength(0);
    state = moderateCommunityEvent(state, event.id, { approve: true, by: "editor" }, ctx);
    expect(state.events[0]).toMatchObject({ status: "approved", moderation: { status: "approved", by: "editor" } });
    expect(eventsForEpisode(state, 2, 5).map((e) => e.id)).toEqual([event.id]);

    state = idea(state, "Druhý nápad").state;
    state = idea(state, "Třetí nápad").state;
    state = idea(state, "Čtvrtý nápad").state;
    expect(() => idea(state, "Pátý nápad")).toThrow(/už má 3 návrhy/);
  });

  it("milník kasy: událost se otevře a schválí, jakmile kasa milník dosáhne", () => {
    const { state, event } = createCommunityEvent(EMPTY, { kind: "milestone", title: "Křest nových dresů", trigger: { milestoneId: "nove-dresy" } }, ctx);
    expect(event.status).toBe("open");
    expect(refreshCommunity(state, { world: ctx.world, rounds: [], now: at(1) }).changed).toEqual([]);
    const reached: WorldState = { ...ctx.world, milestones: ctx.world.milestones.map((m) => (m.id === "nove-dresy" ? { ...m, reached: true } : m)) };
    const r = refreshCommunity(state, { world: reached, rounds: [], now: at(1) });
    expect(r.state.events[0]).toMatchObject({ status: "approved", result: { detail: expect.stringContaining("dosažen") } });
  });

  it("podklady pro scénář: závazná instrukce + kontrola, že díl událost opravdu obsahuje", async () => {
    let { state, event } = poll();
    for (const v of ["a", "b", "c"]) state = voteCommunityPoll(state, event.id, { voterId: v, optionId: "o1" }, at(1));
    state = closeCommunityPoll(state, event.id, at(2));
    const briefs = buildCommunityBriefs(eventsForEpisode(state, 2, 2), ctx);
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toMatchObject({ id: event.id, kind: "detail_vote", value: "Za Boženu!", mustMention: ["Za Boženu!"] });

    const round = await app.getRound(SEED_ROUND);
    const evaluation = evaluateRound(round, ctx.world, at(1));
    const prompt = buildUserPrompt({ episodeNumber: 2, round, evaluation, world: ctx.world, characters: [...ctx.characters], community: briefs });
    expect(prompt).toContain("## Komunita – MUSÍ být v tomto dílu");
    expect(prompt).toContain("Za Boženu!");

    const ep = (text: string) =>
      ({ title: "Díl", synopsis: "", continuityNotes: [], scenes: [{ summary: "", shots: [{ action: text, visualNotes: "", soundNotes: "", dialogue: [] }] }] }) as unknown as EpisodeScript;
    const ok = checkCommunityIncorporation(ep("Na dresu svítí nápis ZA BOŽENU!"), briefs, []);
    expect(ok.community.events[0]).toMatchObject({ id: event.id, incorporated: true });
    expect(ok.warnings).toEqual([]);
    const missing = checkCommunityIncorporation(ep("Nic se nestalo."), briefs, []);
    expect(missing.community.events[0]!.incorporated).toBe(false);
    expect(missing.warnings[0]).toMatch(/^Komunita: .*Nápis na nové dresy.* chybí/);
  });
});

describe("katalog nápadů – rotace bez opakování", () => {
  it("nedávno použitý nápad se nenabídne, dokud neuplyne cooldown; výběr je deterministický", async () => {
    const { app } = await createTestApp();
    const s = await app.snapshot();
    const lib = app.config.storyLibrary;
    const base = { world: s.world, characters: s.characters as Character[], episodeNumber: 3, cooldownEpisodes: 6, tagCooldownEpisodes: 2, offer: app.config.community.library.offer, seed: "round-x" };
    const first = pickFromLibrary(lib, base);
    expect(pickFromLibrary(lib, base)).toEqual(first);
    expect(first.scenes).toHaveLength(2);
    expect(first.dilemmas.length).toBeGreaterThan(0);

    const used = pickIds(first).map((x) => ({ ...x, episode: 2, how: "used" as const, at: s.world.updatedAt }));
    const world = { ...s.world, community: recordLibraryUsage(s.world.community, used) };
    const again = pickFromLibrary(lib, { ...base, world });
    const againIds = new Set(pickIds(again).map((x) => x.itemId));
    for (const u of used) expect(againIds.has(u.itemId), u.itemId).toBe(false);
    expect(again.avoid.titles.length).toBeGreaterThan(0);
    // Po cooldownu (6 dílů) se může vrátit.
    const much = pickFromLibrary(lib, { ...base, world, episodeNumber: 2 + 7 });
    expect(pickIds(much).length).toBe(pickIds(first).length);
  });
});

describe("komunitní události v pipeline (aplikace)", () => {
  it("ukázkové události ze seedu se posunou spolu se seed kolem na „teď“ (v ukázce hned běží)", async () => {
    const { app } = await createTestApp();
    const { events, nextEpisode } = await app.listCommunity();
    expect(nextEpisode).toBe(2);
    const poll = events.find((e) => e.kind === "detail_vote")!;
    expect(poll.status).toBe("open");
    expect(Date.parse(poll.poll!.closesAt)).toBeGreaterThan(T0); // hodiny testu začínají v T0
    expect(Date.parse(poll.poll!.votes[0]!.at)).toBeGreaterThanOrEqual(T0);
    expect(events.find((e) => e.kind === "challenge")?.status).toBe("open");
    expect(events.find((e) => e.kind === "idea")?.status).toBe("proposed");
  });

  it("schválené události se zapracují do příštího dílu, označí se jako použité a katalog si zapamatuje použité nápady", async () => {
    const { app } = await createTestApp();
    const ev = await app.createCommunityEvent({
      kind: "detail_vote",
      title: "Nápis na transparent",
      poll: { question: "Co napíšeme na transparent?", options: [{ label: "Za Boženu!" }, { label: "Led je náš" }] },
    });
    expect(ev.id).toBe("ce-5-napis-na-transparent"); // seed má 4 ukázkové události
    for (const v of ["jana", "petr", "eva"]) await app.voteCommunityPoll("5", { voterId: v, optionId: "o1" });
    expect((await app.closeCommunityPoll(ev.id)).result?.value).toBe("Za Boženu!");

    // Výzva: 3 sdílení ze sítí (ruční import) ji splní.
    const ch = await app.createCommunityEvent({ kind: "challenge", title: "Sdílejte zápas", challenge: { metric: "share", target: 3, reward: "Bohouš si oholí knír" } });
    expect(ch.status).toBe("open");
    await app.ingestManual({ source: "instagram", roundId: SEED_ROUND, interactions: { share: 3 } });
    // Nápad diváka – po schválení čeká na volné místo (max. 2 události na díl).
    const idea = await app.createCommunityEvent({ kind: "idea", title: "Maskot Offík ztratí hlavu", source: { type: "viewer", by: "zuzka" } });
    await app.moderateCommunityEvent(idea.id, { approve: true, by: "editor" });

    const before = await app.listCommunity();
    expect(before.nextEpisode).toBe(2);
    expect(before.events.find((e) => e.id === ch.id)?.status).toBe("approved");
    expect(before.next.map((b) => b.id)).toEqual([ev.id, ch.id]);

    await app.castVote(SEED_ROUND, { voterId: "fanousek", optionId: "B", boost: 5 });
    const { episode } = await app.closeRoundAndGenerate();
    expect(episode.id).toBe("ep-002");
    // Volba B (prodej Ivana) dorovná kasu na nové dresy → ukázkový seed milník „Křest nových dresů“
    // (priorita 3) jde do dílu přednostně, výzva počká na další díl (max. 2 události na díl).
    expect(episode.community?.events).toEqual([
      expect.objectContaining({ id: "ce-3-krest-novych-dresu", kind: "milestone", value: "Nové dresy", incorporated: true }),
      expect.objectContaining({ id: ev.id, kind: "detail_vote", value: "Za Boženu!", incorporated: true }),
    ]);
    const text = JSON.stringify(episode.scenes);
    expect(text).toContain("Za Boženu!");
    expect(text).toContain("Nové dresy");
    expect(episode.qa.warnings.filter((w) => w.startsWith("Komunita"))).toEqual([]);
    expect(episode.community?.libraryIds.length).toBeGreaterThan(0);

    const s = await app.snapshot();
    const byId = new Map(s.world.community.events.map((e) => [e.id, e]));
    expect(byId.get(ev.id)).toMatchObject({ status: "used", usedInEpisode: 2 });
    expect(byId.get("ce-3-krest-novych-dresu")).toMatchObject({ status: "used", usedInEpisode: 2 });
    expect(byId.get(ch.id)?.status).toBe("approved");
    expect(byId.get(idea.id)?.status).toBe("approved");
    expect(s.world.community.libraryUsage.filter((u) => u.episode === 2).map((u) => u.itemId).sort()).toEqual([...episode.community!.libraryIds].sort());

    const after = await app.listCommunity();
    expect(after.nextEpisode).toBe(3);
    expect(after.next.map((b) => b.id)).toEqual([ch.id, idea.id]);

    // Další díl zapracuje výzvu (odměna) i nápad diváka.
    const third = await app.closeRoundAndGenerate();
    expect(third.episode.community?.events.map((e) => [e.id, e.incorporated])).toEqual([
      [ch.id, true],
      [idea.id, true],
    ]);
    expect(JSON.stringify(third.episode.scenes)).toContain("knír");
    // Katalog nápadů (scény, zvraty, dilemata, nouzová řešení) neopakuje nic z předchozího dílu.
    // Vedlejší příhody šablony (interlude:*) se jen střídají v pořadí – díl jich k délce potřebuje většinu.
    const catalog = (ids: string[]) => ids.filter((id) => !id.startsWith("interlude:"));
    const prev = new Set(catalog(episode.community!.libraryIds));
    expect(prev.size).toBeGreaterThan(0);
    expect(catalog(third.episode.community!.libraryIds).filter((id) => prev.has(id))).toEqual([]);
  });
});
