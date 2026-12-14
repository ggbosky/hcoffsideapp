import { z } from "zod";
import { IsoDateSchema, SlugSchema } from "./common";

/*
 * Komunitní smyčka (krok 8): výzvy, hlasování o detailech, speciální události, milníky kasy
 * a nápady diváků. Žije ve stavu světa (`world.community`), takže ji pokrývají zálohy a návrat
 * (krok 7) a generátor scénáře ji dostane spolu se světem.
 *
 *   proposed ──(schválení)──► open ──(hlasování / výzva / milník splněn)──► approved ──(díl)──► used
 *       └──(zamítnutí)──► rejected            └──(termín bez výsledku)──► expired
 */

export const COMMUNITY_EVENT_KINDS = ["challenge", "detail_vote", "special_match", "milestone", "idea"] as const;
export const CommunityEventKindSchema = z.enum(COMMUNITY_EVENT_KINDS);

export const CommunityEventStatusSchema = z.enum(["proposed", "open", "approved", "used", "rejected", "expired"]);

/** Na co se v hlasování o detailu ptáme – určuje, jak ho scénář zapracuje a jak ho zkontrolujeme. */
export const PollFieldSchema = z.enum(["text", "character", "match", "location", "custom"]);

export const PollOptionSchema = z.object({
  id: z.string().regex(/^o\d+$/, "ID možnosti je o1, o2, …"),
  label: z.string().min(1).max(120),
  /** Hodnota, která se dostane do scénáře: text nápisu, ID postavy / lokace, název soupeře… */
  value: z.string().min(1).max(200),
  suggestedBy: z.string().nullable().describe("Kdo možnost navrhl (null = tým)"),
  votes: z.number().int().min(0),
});

export const PollVoteSchema = z.object({
  voterId: z.string(),
  optionId: z.string(),
  at: IsoDateSchema,
});

export const CommunityPollSchema = z.object({
  question: z.string().min(1).max(200),
  field: PollFieldSchema,
  options: z.array(PollOptionSchema).min(2),
  votes: z.array(PollVoteSchema),
  closesAt: IsoDateSchema,
  allowSuggestions: z.boolean().describe("Mohou diváci přidat vlastní možnost (do limitu maxOptions)?"),
  minVotes: z.number().int().min(0).describe("Pod tímto počtem hlasů se po termínu nerozhodne (událost vyprší)"),
});

export const CHALLENGE_METRICS = ["points", "votes", "interactions", "like", "comment", "share", "follow"] as const;
export const ChallengeMetricSchema = z.enum(CHALLENGE_METRICS);

export const CommunityChallengeSchema = z.object({
  metric: ChallengeMetricSchema.describe("Co se počítá: body do kasy, hlasy, interakce celkem, nebo jeden typ interakce"),
  target: z.number().positive(),
  startedAt: IsoDateSchema,
  endsAt: IsoDateSchema,
  progress: z.number().min(0),
  reward: z.string().describe("Co komunita splněním výzvy získá (dostane se do scénáře)"),
});

export const CommunityTriggerSchema = z.object({
  milestoneId: SlugSchema.nullable().describe("Událost nastane po dosažení milníku"),
  treasuryTotal: z.number().nullable().describe("…nebo když celkem vybrané body (totalRaised) dosáhnou hodnoty"),
});

export const CommunityResultSchema = z.object({
  value: z.string(),
  label: z.string(),
  detail: z.string(),
  decidedAt: IsoDateSchema,
});

export const CommunityEventSchema = z.object({
  id: z.string().regex(/^ce-[a-z0-9-]+$/, "ID události začíná ce-"),
  kind: CommunityEventKindSchema,
  title: z.string().min(1).max(120),
  description: z.string().max(600),
  status: CommunityEventStatusSchema,
  source: z.object({
    type: z.enum(["viewer", "team", "system"]),
    by: z.string(),
    platform: z.string().nullable(),
  }),
  /** Pokyn pro scenáristu – jak událost zapracovat (doplní se i automaticky podle druhu). */
  scriptHint: z.string().max(400),
  priority: z.number().int().min(1).max(3).describe("3 = musí do nejbližšího dílu, 1 = až bude místo"),
  targetEpisode: z.number().int().min(1).nullable().describe("Nejdřívější díl, do kterého událost patří (null = hned)"),
  poll: CommunityPollSchema.nullable(),
  challenge: CommunityChallengeSchema.nullable(),
  trigger: CommunityTriggerSchema.nullable(),
  result: CommunityResultSchema.nullable(),
  usedInEpisode: z.number().int().nullable(),
  moderation: z
    .object({ status: z.enum(["approved", "rejected"]), by: z.string(), note: z.string().nullable(), at: IsoDateSchema })
    .nullable(),
  createdAt: IsoDateSchema,
  updatedAt: IsoDateSchema,
});

/** Kdy byl použit nápad z katalogu (config/story-library.json) – aby se klišé neopakovala. */
export const LibraryUsageSchema = z.object({
  itemId: z.string(),
  kind: z.enum(["scene", "twist", "dilemma", "fallback", "interlude"]),
  episode: z.number().int(),
  /** used = šablona ho skutečně použila, offered = Claude ho dostal jako inspiraci. */
  how: z.enum(["used", "offered"]),
  at: IsoDateSchema,
});

export const CommunityStateSchema = z.object({
  events: z.array(CommunityEventSchema),
  libraryUsage: z.array(LibraryUsageSchema).describe("Posledních ~300 použití položek katalogu nápadů"),
});

export const EMPTY_COMMUNITY = { events: [], libraryUsage: [] } as const;

/** Co z komunity a katalogu dostal díl (uloží se do EpisodeScript.community). */
export const EpisodeCommunitySchema = z.object({
  events: z.array(
    z.object({
      id: z.string(),
      kind: CommunityEventKindSchema,
      title: z.string(),
      value: z.string().nullable(),
      incorporated: z.boolean().describe("Kontrola našla událost ve scénáři (text, postava, …)"),
    }),
  ),
  libraryIds: z.array(z.string()),
});

export type CommunityEventKind = z.infer<typeof CommunityEventKindSchema>;
export type CommunityEventStatus = z.infer<typeof CommunityEventStatusSchema>;
export type PollField = z.infer<typeof PollFieldSchema>;
export type PollOption = z.infer<typeof PollOptionSchema>;
export type CommunityPoll = z.infer<typeof CommunityPollSchema>;
export type ChallengeMetric = z.infer<typeof ChallengeMetricSchema>;
export type CommunityChallenge = z.infer<typeof CommunityChallengeSchema>;
export type CommunityEvent = z.infer<typeof CommunityEventSchema>;
export type LibraryUsage = z.infer<typeof LibraryUsageSchema>;
export type CommunityState = z.infer<typeof CommunityStateSchema>;
export type EpisodeCommunity = z.infer<typeof EpisodeCommunitySchema>;
