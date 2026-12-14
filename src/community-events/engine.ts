import type {
  ChallengeMetric,
  Character,
  CommunityEvent,
  CommunityEventKind,
  CommunityPoll,
  CommunityState,
  PollField,
  VotingRound,
  WorldState,
} from "../domain";
import { AppError, conflict, notFound } from "../shared/errors";
import type { CommunityConfig } from "./config";

/*
 * Čisté funkce nad stavem komunity (world.community). Nic neukládají – volající (SeriesApp)
 * je spouští pod zámkem a výsledek uloží jedním commitem spolu se světem.
 */

export interface CommunityCtx {
  world: WorldState;
  characters: readonly Character[];
  cfg: CommunityConfig;
  now: string;
}

export interface CreateEventInput {
  kind: CommunityEventKind;
  title: string;
  description?: string;
  scriptHint?: string;
  priority?: number;
  targetEpisode?: number | null;
  source?: { type?: "viewer" | "team" | "system"; by?: string; platform?: string | null };
  poll?: {
    question: string;
    field?: PollField;
    options: { label?: string; value?: string }[];
    durationHours?: number;
    allowSuggestions?: boolean;
    minVotes?: number;
  } | null;
  challenge?: { metric: ChallengeMetric; target: number; durationHours?: number; reward: string } | null;
  trigger?: { milestoneId?: string | null; treasuryTotal?: number | null } | null;
}

const bad = (message: string, code = "invalid_community_event") => new AppError(message, 400, code);
const hoursFrom = (iso: string, h: number) => new Date(Date.parse(iso) + h * 3_600_000).toISOString();
const ACTIVE: ReadonlySet<CommunityEvent["status"]> = new Set(["proposed", "open"]);

export const KIND_LABELS: Record<CommunityEventKind, string> = {
  challenge: "Komunitní výzva",
  detail_vote: "Hlasování o detailu",
  special_match: "Speciální zápas",
  milestone: "Milník kasy",
  idea: "Nápad diváka",
};

export const STATUS_LABELS: Record<CommunityEvent["status"], string> = {
  proposed: "čeká na schválení",
  open: "probíhá",
  approved: "připraveno do dílu",
  used: "použito v dílu",
  rejected: "zamítnuto",
  expired: "vypršelo",
};

/** „Nápis na dres!“ → nápis-na-dres → napis-na-dres (bez diakritiky, max. 32 znaků). */
export function slugify(text: string): string {
  return (
    text
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .split("-")
      .reduce<{ s: string; done: boolean }>(
        (acc, w) => {
          if (acc.done || !w) return acc;
          if (!acc.s) return { s: w, done: false };
          return acc.s.length + w.length + 1 <= 32 ? { s: `${acc.s}-${w}`, done: false } : { s: acc.s, done: true };
        },
        { s: "", done: false },
      )
      .s.slice(0, 32) || "udalost"
  );
}

/** Normalizace pro porovnání textů (duplicitní návrhy, kontrola ve scénáři). */
export function normalizeText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function findEvent(state: CommunityState, id: string): CommunityEvent {
  const ev = state.events.find((e) => e.id === id);
  if (!ev) throw notFound(`Komunitní událost ${id}`);
  return ev;
}

function replace(state: CommunityState, ev: CommunityEvent): CommunityState {
  return { ...state, events: state.events.map((e) => (e.id === ev.id ? ev : e)) };
}

function pollOptions(field: PollField, raw: { label?: string; value?: string }[], c: CommunityCtx): CommunityPoll["options"] {
  const { cfg, characters, world } = c;
  if (raw.length < cfg.polls.minOptions) throw bad(`Hlasování potřebuje aspoň ${cfg.polls.minOptions} možnosti.`);
  if (raw.length > cfg.polls.maxOptions) throw bad(`Hlasování může mít nejvýš ${cfg.polls.maxOptions} možností.`);
  const seen = new Set<string>();
  return raw.map((o, i) => {
    const { label, value } = resolveOption(field, o, characters, world);
    if (label.length > cfg.polls.maxLabelLength) throw bad(`Možnost „${label.slice(0, 30)}…“ je delší než ${cfg.polls.maxLabelLength} znaků.`);
    const key = normalizeText(value);
    if (seen.has(key)) throw bad(`Možnost „${label}“ je v hlasování dvakrát.`);
    seen.add(key);
    return { id: `o${i + 1}`, label, value, suggestedBy: null, votes: 0 };
  });
}

/** Možnost hlasování: u postav a lokací musí hodnota odkazovat na existující ID (lze zadat i jméno). */
function resolveOption(
  field: PollField,
  o: { label?: string; value?: string },
  characters: readonly Character[],
  world: WorldState,
): { label: string; value: string } {
  const label = (o.label ?? o.value ?? "").trim();
  const value = (o.value ?? o.label ?? "").trim();
  if (!label || !value) throw bad("Každá možnost hlasování potřebuje text.");
  if (field === "character") {
    const key = normalizeText(value);
    const c = characters.find((ch) => ch.id === value || normalizeText(ch.name) === key || (ch.nickname && normalizeText(ch.nickname) === key));
    if (!c) throw bad(`Postava „${value}“ ve seriálu není (použij ID nebo jméno postavy).`);
    if (c.status !== "active") throw bad(`Postava ${c.name} teď ve seriálu nehraje (status ${c.status}).`);
    return { label: o.label?.trim() || c.name, value: c.id };
  }
  if (field === "location") {
    const key = normalizeText(value);
    const l = world.locations.find((loc) => loc.id === value || normalizeText(loc.name) === key);
    if (!l) throw bad(`Lokace „${value}“ ve světě není.`);
    return { label: o.label?.trim() || l.name, value: l.id };
  }
  return { label, value };
}

/** Založí komunitní událost (výzva, hlasování o detailu, speciální zápas, milník, nápad diváka). */
export function createCommunityEvent(state: CommunityState, input: CreateEventInput, c: CommunityCtx): { state: CommunityState; event: CommunityEvent } {
  const { cfg, now } = c;
  const title = input.title?.trim();
  if (!title) throw bad("Událost potřebuje název.");
  if (title.length > 120) throw bad("Název události je delší než 120 znaků.");
  const description = (input.description ?? "").trim();
  const source = {
    type: input.source?.type ?? "team",
    by: input.source?.by?.trim() || (input.source?.type === "viewer" ? "anonym" : "tym"),
    platform: input.source?.platform?.trim() || null,
  } as const;
  if (input.kind === "idea" && description.length + title.length > cfg.ideas.maxLength) {
    throw bad(`Nápad je delší než ${cfg.ideas.maxLength} znaků.`);
  }
  const active = state.events.filter((e) => ACTIVE.has(e.status));
  if (active.length >= cfg.events.maxOpen) throw conflict(`Najednou může běžet nejvýš ${cfg.events.maxOpen} navržených/otevřených událostí.`, "community_full");
  if (source.type === "viewer" && active.filter((e) => e.source.by === source.by).length >= cfg.ideas.maxOpenPerUser) {
    throw conflict(`${source.by} už má ${cfg.ideas.maxOpenPerUser} návrhy ve hře – počkej, až se o nich rozhodne.`, "too_many_ideas");
  }

  let poll: CommunityPoll | null = null;
  if (input.poll) {
    const field = input.poll.field ?? "text";
    poll = {
      question: input.poll.question?.trim() || title,
      field,
      options: pollOptions(field, input.poll.options ?? [], c),
      votes: [],
      closesAt: hoursFrom(now, input.poll.durationHours ?? cfg.polls.durationHours),
      allowSuggestions: input.poll.allowSuggestions ?? (field === "text" || field === "custom" ? cfg.polls.allowSuggestions : false),
      minVotes: input.poll.minVotes ?? cfg.polls.minVotes,
    };
  }
  if (input.kind === "detail_vote" && !poll) throw bad("Hlasování o detailu potřebuje otázku a možnosti (poll).");

  let challenge: CommunityEvent["challenge"] = null;
  if (input.kind === "challenge") {
    const ch = input.challenge;
    if (!ch || !(ch.target > 0)) throw bad("Komunitní výzva potřebuje metriku a cíl (challenge.metric, challenge.target).");
    if (!ch.reward?.trim()) throw bad("Komunitní výzva potřebuje odměnu (co se splněním stane v dílu).");
    challenge = { metric: ch.metric, target: ch.target, startedAt: now, endsAt: hoursFrom(now, ch.durationHours ?? cfg.challenges.durationHours), progress: 0, reward: ch.reward.trim() };
  }

  let trigger: CommunityEvent["trigger"] = null;
  if (input.kind === "milestone") {
    const milestoneId = input.trigger?.milestoneId ?? null;
    const treasuryTotal = input.trigger?.treasuryTotal ?? null;
    if (!milestoneId && treasuryTotal === null) throw bad("Událost milníku potřebuje milník (trigger.milestoneId) nebo částku (trigger.treasuryTotal).");
    if (milestoneId && !c.world.milestones.some((m) => m.id === milestoneId)) throw bad(`Milník „${milestoneId}“ ve světě není.`);
    trigger = { milestoneId, treasuryTotal };
  }

  const needsModeration = source.type === "viewer" && cfg.ideas.requireApproval;
  const status: CommunityEvent["status"] = needsModeration ? "proposed" : poll || challenge || trigger ? "open" : "approved";
  const priority = Math.min(3, Math.max(1, Math.round(input.priority ?? (input.kind === "milestone" ? 3 : 2))));
  const n = state.events.length + 1;
  let id = `ce-${n}-${slugify(title)}`;
  while (state.events.some((e) => e.id === id)) id = `${id}-x`;
  const event: CommunityEvent = {
    id,
    kind: input.kind,
    title,
    description,
    status,
    source,
    scriptHint: (input.scriptHint ?? "").trim().slice(0, 400),
    priority,
    targetEpisode: input.targetEpisode ?? null,
    poll,
    challenge,
    trigger,
    result: null,
    usedInEpisode: null,
    moderation: null,
    createdAt: now,
    updatedAt: now,
  };
  return { state: { ...state, events: [...state.events, event] }, event };
}

/** Moderace: schválení navrženého nápadu / hlasování, nebo zamítnutí čehokoli, co ještě nebylo použito. */
export function moderateCommunityEvent(
  state: CommunityState,
  id: string,
  decision: { approve: boolean; by?: string; note?: string | null },
  c: Pick<CommunityCtx, "cfg" | "now">,
): CommunityState {
  const ev = findEvent(state, id);
  const moderation = { status: decision.approve ? "approved" : "rejected", by: decision.by?.trim() || "editor", note: decision.note?.trim() || null, at: c.now } as const;
  if (!decision.approve) {
    if (ev.status === "used") throw conflict(`Událost ${id} už je zapracovaná v dílu ${ev.usedInEpisode} – zamítnout ji nejde.`, "community_used");
    return replace(state, { ...ev, status: "rejected", moderation, updatedAt: c.now });
  }
  if (ev.status !== "proposed") throw conflict(`Událost ${id} nečeká na schválení (stav: ${STATUS_LABELS[ev.status]}).`, "community_not_proposed");
  // Po schválení běží hlasování / výzva od teď celou délku.
  const poll = ev.poll ? { ...ev.poll, closesAt: maxIso(ev.poll.closesAt, hoursFrom(c.now, c.cfg.polls.durationHours)) } : null;
  const challenge = ev.challenge
    ? { ...ev.challenge, startedAt: c.now, endsAt: hoursFrom(c.now, Math.max(1, (Date.parse(ev.challenge.endsAt) - Date.parse(ev.challenge.startedAt)) / 3_600_000)) }
    : null;
  const status = poll || challenge || ev.trigger ? "open" : "approved";
  return replace(state, { ...ev, poll, challenge, status, moderation, updatedAt: c.now });
}

const maxIso = (a: string, b: string) => (a > b ? a : b);

/** Hlas v hlasování o detailu – jeden hlas na fanouška. */
export function voteCommunityPoll(state: CommunityState, id: string, input: { voterId: string; optionId: string }, now: string): CommunityState {
  const ev = findEvent(state, id);
  const poll = ev.poll;
  if (!poll) throw bad(`Událost ${id} nemá hlasování.`);
  if (ev.status !== "open") throw conflict(`Hlasování ${id} neběží (stav: ${STATUS_LABELS[ev.status]}).`, "poll_closed");
  if (now >= poll.closesAt) throw conflict(`Hlasování ${id} už skončilo.`, "poll_closed");
  const voterId = input.voterId?.trim();
  if (!voterId) throw bad("Chybí přezdívka hlasujícího (voterId).");
  if (poll.votes.some((v) => v.voterId === voterId)) throw conflict(`${voterId} už v tomto hlasování hlasoval(a).`, "duplicate_vote");
  const option = poll.options.find((o) => o.id === input.optionId);
  if (!option) throw bad(`Možnost ${input.optionId} v hlasování ${id} není.`);
  return replace(state, {
    ...ev,
    poll: {
      ...poll,
      options: poll.options.map((o) => (o.id === option.id ? { ...o, votes: o.votes + 1 } : o)),
      votes: [...poll.votes, { voterId, optionId: option.id, at: now }],
    },
    updatedAt: now,
  });
}

/** Divák navrhne vlastní možnost do běžícího hlasování (heslo, nápis…). */
export function suggestPollOption(
  state: CommunityState,
  id: string,
  input: { by: string; label: string; value?: string },
  c: CommunityCtx,
): { state: CommunityState; optionId: string } {
  const ev = findEvent(state, id);
  const poll = ev.poll;
  if (!poll || ev.status !== "open" || c.now >= poll.closesAt) throw conflict(`Do hlasování ${id} už nejde přidávat možnosti.`, "poll_closed");
  if (!poll.allowSuggestions) throw conflict(`Hlasování ${id} nepřijímá návrhy diváků.`, "suggestions_disabled");
  if (poll.options.length >= c.cfg.polls.maxOptions) throw conflict(`Hlasování ${id} už má maximum ${c.cfg.polls.maxOptions} možností.`, "poll_full");
  const resolved = resolveOption(poll.field, { label: input.label, value: input.value }, c.characters, c.world);
  if (resolved.label.length > c.cfg.polls.maxLabelLength) throw bad(`Návrh je delší než ${c.cfg.polls.maxLabelLength} znaků.`);
  if (poll.options.some((o) => normalizeText(o.value) === normalizeText(resolved.value))) throw conflict(`Možnost „${resolved.label}“ už v hlasování je.`, "duplicate_option");
  const optionId = `o${poll.options.length + 1}`;
  const option = { id: optionId, ...resolved, suggestedBy: input.by?.trim() || "anonym", votes: 0 };
  return { state: replace(state, { ...ev, poll: { ...poll, options: [...poll.options, option] }, updatedAt: c.now }), optionId };
}

/**
 * Uzavře hlasování o detailu: vítěz = nejvíc hlasů (remíza → dřív přidaná možnost).
 * Pod `minVotes` se rozhodne jen s `force`; po termínu bez dost hlasů událost vyprší.
 */
export function closeCommunityPoll(state: CommunityState, id: string, now: string, opts: { force?: boolean } = {}): CommunityState {
  const ev = findEvent(state, id);
  const poll = ev.poll;
  if (!poll) throw bad(`Událost ${id} nemá hlasování.`);
  if (ev.status !== "open") throw conflict(`Hlasování ${id} neběží (stav: ${STATUS_LABELS[ev.status]}).`, "poll_closed");
  const total = poll.votes.length;
  const expiredNow = now >= poll.closesAt;
  if (total === 0 || (total < poll.minVotes && !opts.force)) {
    if (!expiredNow && !opts.force) throw conflict(`Hlasování ${id} má ${total} z potřebných ${poll.minVotes} hlasů (uzavřít i tak: force).`, "poll_not_enough_votes");
    return replace(state, { ...ev, status: "expired", updatedAt: now, result: null });
  }
  const winner = [...poll.options].sort((a, b) => b.votes - a.votes || Number(a.id.slice(1)) - Number(b.id.slice(1)))[0]!;
  const share = Math.round((winner.votes / total) * 100);
  return replace(state, {
    ...ev,
    status: "approved",
    poll: { ...poll, closesAt: expiredNow ? poll.closesAt : now },
    result: { value: winner.value, label: winner.label, detail: `${winner.votes} z ${total} hlasů (${share} %)`, decidedAt: now },
    updatedAt: now,
  });
}

/** Kolik výzva nasbírala: body, hlasy nebo interakce ve všech kolech v okně výzvy (vč. importů ze sítí). */
export function challengeProgress(challenge: NonNullable<CommunityEvent["challenge"]>, rounds: readonly VotingRound[]): number {
  const from = challenge.startedAt;
  const to = challenge.endsAt;
  const inWindow = (at: string) => at >= from && at <= to;
  let sum = 0;
  for (const r of rounds) {
    for (const c of r.contributions) {
      if (!inWindow(c.at)) continue;
      // Import ze sítí je jeden souhrnný příspěvek – počet je v poznámce („… +120“).
      const count = c.userId.startsWith("ext.") ? Math.abs(Number(/([+-]?\d+)\s*$/.exec(c.note ?? "")?.[1] ?? 1)) : 1;
      switch (challenge.metric) {
        case "points":
          sum += c.points;
          break;
        case "votes":
          if (c.type === "vote") sum += count;
          break;
        case "interactions":
          if (c.type !== "vote" && c.type !== "boost") sum += count;
          break;
        default:
          if (c.type === challenge.metric) sum += count;
      }
    }
  }
  return Math.round(sum * 100) / 100;
}

const METRIC_LABELS: Record<ChallengeMetric, string> = {
  points: "bodů",
  votes: "hlasů",
  interactions: "interakcí",
  like: "lajků",
  comment: "komentářů",
  share: "sdílení",
  follow: "nových sledujících",
};
export const metricLabel = (m: ChallengeMetric) => METRIC_LABELS[m];

/**
 * Posune komunitní události v čase: uzavře hlasování po termínu, spočítá postup výzev,
 * vyhodnotí milníky kasy. Volá se při uzavření kola (před psaním dílu) a při zobrazení přehledu.
 */
export function refreshCommunity(state: CommunityState, c: { world: WorldState; rounds: readonly VotingRound[]; now: string }): { state: CommunityState; changed: string[] } {
  let next = state;
  const changed: string[] = [];
  for (const ev of state.events) {
    if (ev.status !== "open") continue;
    if (ev.poll && c.now >= ev.poll.closesAt) {
      next = closeCommunityPoll(next, ev.id, c.now);
      changed.push(ev.id);
      continue;
    }
    if (ev.challenge) {
      const progress = challengeProgress(ev.challenge, c.rounds);
      const ch = { ...ev.challenge, progress };
      if (progress >= ch.target) {
        next = replace(next, {
          ...ev,
          challenge: ch,
          status: "approved",
          result: { value: ch.reward, label: ev.title, detail: `Splněno: ${progress} z ${ch.target} ${metricLabel(ch.metric)}`, decidedAt: c.now },
          updatedAt: c.now,
        });
        changed.push(ev.id);
      } else if (c.now >= ch.endsAt) {
        next = replace(next, { ...ev, challenge: ch, status: "expired", updatedAt: c.now });
        changed.push(ev.id);
      } else if (progress !== ev.challenge.progress) {
        next = replace(next, { ...ev, challenge: ch, updatedAt: c.now });
      }
      continue;
    }
    if (ev.trigger) {
      const m = ev.trigger.milestoneId ? c.world.milestones.find((x) => x.id === ev.trigger!.milestoneId) : null;
      const byMilestone = Boolean(m?.reached);
      const byTotal = ev.trigger.treasuryTotal !== null && c.world.treasury.totalRaised >= ev.trigger.treasuryTotal;
      if (byMilestone || byTotal) {
        next = replace(next, {
          ...ev,
          status: "approved",
          result: {
            value: m?.title ?? `${ev.trigger.treasuryTotal} ${c.world.treasury.currency}`,
            label: ev.title,
            detail: byMilestone ? `Milník „${m!.title}“ dosažen` : `Celkem vybráno ${c.world.treasury.totalRaised} ${c.world.treasury.currency}`,
            decidedAt: c.now,
          },
          updatedAt: c.now,
        });
        changed.push(ev.id);
      }
    }
  }
  return { state: next, changed };
}

/** Schválené události připravené pro díl `episodeNumber` (podle priority, pak podle stáří). */
export function eventsForEpisode(state: CommunityState, episodeNumber: number, max: number): CommunityEvent[] {
  return state.events
    .filter((e) => e.status === "approved" && (e.targetEpisode === null || e.targetEpisode <= episodeNumber))
    .sort((a, b) => b.priority - a.priority || a.createdAt.localeCompare(b.createdAt))
    .slice(0, max);
}

/** Označí události jako zapracované do dílu. */
export function markEventsUsed(state: CommunityState, ids: readonly string[], episodeNumber: number, now: string): CommunityState {
  if (ids.length === 0) return state;
  const set = new Set(ids);
  return {
    ...state,
    events: state.events.map((e) => (set.has(e.id) && e.status === "approved" ? { ...e, status: "used" as const, usedInEpisode: episodeNumber, updatedAt: now } : e)),
  };
}

/** Posune všechny časy komunitních událostí (seed data → „teď“, stejně jako seed kolo). */
export function shiftCommunityTimes(state: CommunityState, deltaMs: number): CommunityState {
  if (!deltaMs || state.events.length === 0) return state;
  const s = (iso: string) => new Date(Date.parse(iso) + deltaMs).toISOString();
  return {
    ...state,
    events: state.events.map((e) => ({
      ...e,
      createdAt: s(e.createdAt),
      updatedAt: s(e.updatedAt),
      poll: e.poll ? { ...e.poll, closesAt: s(e.poll.closesAt), votes: e.poll.votes.map((v) => ({ ...v, at: s(v.at) })) } : null,
      challenge: e.challenge ? { ...e.challenge, startedAt: s(e.challenge.startedAt), endsAt: s(e.challenge.endsAt) } : null,
      result: e.result ? { ...e.result, decidedAt: s(e.result.decidedAt) } : null,
      moderation: e.moderation ? { ...e.moderation, at: s(e.moderation.at) } : null,
    })),
    libraryUsage: state.libraryUsage.map((u) => ({ ...u, at: s(u.at) })),
  };
}
