import { z } from "zod";
import { FlagValueSchema, IsoDateSchema, SlugSchema } from "./common";

export const OptionIdSchema = z.string().regex(/^[A-D]$/, "ID možnosti je písmeno A–D");
export type OptionId = z.infer<typeof OptionIdSchema>;

/** Dopad rozhodnutí na svět. */
export const OptionEffectsSchema = z.object({
  treasuryDelta: z.number().describe("Příjem (+) nebo výdaj (−) navíc, např. prodej hráče +150"),
  setFlags: z.record(z.string(), FlagValueSchema).describe("Příznaky světa, které se nastaví"),
  unlockMilestoneIds: z.array(SlugSchema).describe("Milníky/vylepšení, které rozhodnutí odemkne"),
});

/** Nouzové řešení – použije se, když na vítěznou možnost nejsou v kase body. */
export const FallbackPlanSchema = z.object({
  label: z.string(),
  description: z.string(),
  cost: z.number().min(0).describe("Cena improvizace; zaplatí se nejvýš tolik, kolik v kase je"),
  effects: OptionEffectsSchema,
});

export const VoteOptionSchema = z.object({
  id: OptionIdSchema,
  label: z.string(),
  description: z.string(),
  cost: z.number().min(0).describe("Rozpočtový cíl – cena splnění této volby z klubové kasy"),
  effects: OptionEffectsSchema.describe("Efekt při plném splnění (kasa pokryje cenu)"),
  fallback: FallbackPlanSchema,
});

export const VoteSchema = z.object({
  voterId: z.string(),
  sessionId: z.string().nullable().describe("ID relace prohlížeče – ochrana proti hlasování pod více přezdívkami"),
  optionId: OptionIdSchema,
  boost: z.number().int().min(0).describe("Body z konta, které hlasující přidal"),
  weight: z.number().int().min(1).describe("Váha hlasu = 1 + boost"),
  castAt: IsoDateSchema,
});

/** Jakýkoli příspěvek do kasy během kola: hlas, posílení, like, komentář, sdílení, sledování… */
export const ContributionSchema = z.object({
  id: z.string(),
  type: z.string().describe("Klíč z config/economy.json › interactions, nebo 'boost'"),
  userId: z.string(),
  sessionId: z.string().nullable(),
  points: z.number(),
  at: IsoDateSchema,
  requestId: z.string().nullable().describe("Klíč idempotence – opakovaný požadavek se nezapočte dvakrát"),
  note: z.string().nullable(),
});

export const RoundRulesSchema = z.object({
  quorumWeight: z.number().int().min(0).describe("Minimální součet vah hlasů; pod ním vyhrává výchozí možnost"),
  tieBreak: z.enum(["default", "seeded-random"]).describe("Jak rozhodnout remízu"),
  defaultOptionId: OptionIdSchema.describe("Výchozí možnost při nedosažení kvóra / remíze"),
  maxBoostPerVote: z.number().int().min(0),
});

export const ResolutionMethodSchema = z.enum(["majority", "tie_break", "quorum_default"]);
export type ResolutionMethod = z.infer<typeof ResolutionMethodSchema>;

export const RoundOutcomeSchema = z.enum(["funded", "fallback"]);
export type RoundOutcome = z.infer<typeof RoundOutcomeSchema>;

export const TallyEntrySchema = z.object({
  optionId: OptionIdSchema,
  votes: z.number().int(),
  weight: z.number().int(),
});

/** Výsledek Evaluation Engine – uloží se do kola a předá generátoru scénáře. */
export const RoundEvaluationSchema = z.object({
  roundId: z.string(),
  winnerOptionId: OptionIdSchema,
  method: ResolutionMethodSchema,
  tally: z.array(TallyEntrySchema),
  totalVotes: z.number().int(),
  totalWeight: z.number().int(),
  roundPoints: z.number().describe("Body nasbírané do kasy během kola"),
  pointsByType: z.record(z.string(), z.number()),
  outcome: RoundOutcomeSchema.describe("funded = kasa pokryla cenu, fallback = nouzové řešení"),
  cost: z.number().describe("Cena vítězné možnosti"),
  balanceBefore: z.number(),
  shortfall: z.number().describe("Kolik bodů chybělo (0 při splnění)"),
  spent: z.number().describe("Kolik se skutečně odečetlo z kasy"),
  balanceAfter: z.number(),
  applied: z.object({
    label: z.string(),
    description: z.string(),
    effects: OptionEffectsSchema,
  }),
  unlockedMilestoneIds: z.array(z.string()),
  note: z.string(),
  decidedAt: IsoDateSchema,
});

/**
 * Souhrnné interakce z externího zdroje (YouTube, Instagram, vlastní web…) za kolo – krok 6.
 * Drží POSLEDNÍ známé součty (pro přepočet rozdílu při dalším importu) a historii dávek.
 * Body se zároveň zapisují jako běžné příspěvky (contributions) od uživatele `ext.<zdroj>`.
 */
export const ExternalBatchLogSchema = z.object({
  batchId: z.string(),
  at: IsoDateSchema,
  mode: z.enum(["cumulative", "delta"]),
  provider: z.string().describe("webhook-file | manual | …"),
  pointsDelta: z.number(),
  votesDelta: z.number().int(),
  note: z.string(),
});

export const ExternalSourceTallySchema = z.object({
  source: z.string(),
  label: z.string(),
  votes: z.record(OptionIdSchema, z.number().int().min(0)).describe("Hlasy podle možností (součty)"),
  interactions: z.record(z.string(), z.number().int().min(0)).describe("like, comment, share, follow… (součty)"),
  voteWeight: z.number().min(0).describe("Váha jednoho externího hlasu v hlasování"),
  points: z.number().describe("Body připsané do kasy z tohoto zdroje v kole"),
  batches: z.array(ExternalBatchLogSchema),
  updatedAt: IsoDateSchema,
});

export const RoundStatusSchema = z.enum(["open", "closed"]);

export const VotingRoundSchema = z
  .object({
    id: z.string(),
    forEpisode: z.number().int().min(1).describe("Číslo dílu, o jehož ději se hlasuje"),
    question: z.string(),
    context: z.string().describe("Krátké shrnutí situace pro diváky"),
    options: z.array(VoteOptionSchema).min(2).max(4),
    votes: z.array(VoteSchema),
    contributions: z.array(ContributionSchema),
    rules: RoundRulesSchema,
    status: RoundStatusSchema,
    result: RoundEvaluationSchema.nullable(),
    openedAt: IsoDateSchema,
    closesAt: IsoDateSchema.describe("Čas ukončení hlasování"),
    episodeId: z.string().nullable().describe("Díl, který z kola vznikl"),
    nextRoundId: z.string().nullable(),
    external: z.array(ExternalSourceTallySchema).optional().describe("Importované interakce ze sítí a webu (krok 6)"),
  })
  .superRefine((round, ctx) => {
    const ids = round.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "ID možností musí být unikátní", path: ["options"] });
    }
    if (!ids.includes(round.rules.defaultOptionId)) {
      ctx.addIssue({ code: "custom", message: "defaultOptionId musí odkazovat na existující možnost", path: ["rules"] });
    }
  });

export const VotingRoundListSchema = z.array(VotingRoundSchema);

export const VoterSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  points: z.number().int().min(0).describe("Osobní konto bodů pro posilování hlasů"),
  votesCast: z.number().int().min(0),
  joinedAt: IsoDateSchema,
  followedAt: IsoDateSchema.nullable(),
});
export const VoterListSchema = z.array(VoterSchema);

export type OptionEffects = z.infer<typeof OptionEffectsSchema>;
export type FallbackPlan = z.infer<typeof FallbackPlanSchema>;
export type VoteOption = z.infer<typeof VoteOptionSchema>;
export type Vote = z.infer<typeof VoteSchema>;
export type Contribution = z.infer<typeof ContributionSchema>;
export type RoundRules = z.infer<typeof RoundRulesSchema>;
export type TallyEntry = z.infer<typeof TallyEntrySchema>;
export type RoundEvaluation = z.infer<typeof RoundEvaluationSchema>;
export type VotingRound = z.infer<typeof VotingRoundSchema>;
export type Voter = z.infer<typeof VoterSchema>;
export type ExternalSourceTally = z.infer<typeof ExternalSourceTallySchema>;
export type ExternalBatchLog = z.infer<typeof ExternalBatchLogSchema>;
