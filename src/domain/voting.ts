import { z } from "zod";
import { FlagValueSchema, IsoDateSchema } from "./common";

export const OptionIdSchema = z.string().regex(/^[A-D]$/, "ID možnosti je písmeno A–D");
export type OptionId = z.infer<typeof OptionIdSchema>;

/** Dopad vítězné možnosti na svět (uplatní se při uzavření kola). */
export const OptionEffectsSchema = z.object({
  treasuryDelta: z.number().describe("Změna klubové kasy"),
  setFlags: z.record(z.string(), FlagValueSchema).describe("Příznaky světa, které se nastaví"),
});

export const VoteOptionSchema = z.object({
  id: OptionIdSchema,
  label: z.string(),
  description: z.string(),
  effects: OptionEffectsSchema,
});

export const VoteSchema = z.object({
  voterId: z.string(),
  optionId: OptionIdSchema,
  boost: z.number().int().min(0).describe("Body, které hlasující vložil navíc"),
  weight: z.number().int().min(1).describe("Váha hlasu = 1 + boost"),
  castAt: IsoDateSchema,
});

export const RoundRulesSchema = z.object({
  quorumWeight: z.number().int().min(0).describe("Minimální součet vah; pod ním se použije nouzové řešení"),
  tieBreak: z.enum(["fallback", "seeded-random"]).describe("Jak rozhodnout remízu"),
  fallbackOptionId: OptionIdSchema.describe("Nouzové řešení při nedosaženém kvóru / remíze"),
  maxBoostPerVote: z.number().int().min(0),
});

export const ResolutionMethodSchema = z.enum(["majority", "tie_break", "fallback_quorum"]);
export type ResolutionMethod = z.infer<typeof ResolutionMethodSchema>;

export const TallyEntrySchema = z.object({
  optionId: OptionIdSchema,
  votes: z.number().int(),
  weight: z.number().int(),
});

export const RoundResultSchema = z.object({
  winnerOptionId: OptionIdSchema,
  method: ResolutionMethodSchema,
  tally: z.array(TallyEntrySchema),
  totalVotes: z.number().int(),
  totalWeight: z.number().int(),
  note: z.string(),
  decidedAt: IsoDateSchema,
});

export const RoundStatusSchema = z.enum(["open", "closed", "consumed"]);

export const VotingRoundSchema = z
  .object({
    id: z.string(),
    forEpisode: z.number().int().min(1).describe("Číslo dílu, o jehož ději se hlasuje"),
    question: z.string(),
    context: z.string().describe("Krátké shrnutí situace pro diváky"),
    options: z.array(VoteOptionSchema).min(2).max(4),
    votes: z.array(VoteSchema),
    rules: RoundRulesSchema,
    status: RoundStatusSchema.describe("open → closed (vyhodnoceno) → consumed (díl vygenerován)"),
    result: RoundResultSchema.nullable(),
    openedAt: IsoDateSchema,
    closesAt: IsoDateSchema.nullable(),
    episodeId: z.string().nullable().describe("ID dílu, který z kola vznikl"),
  })
  .superRefine((round, ctx) => {
    const ids = round.options.map((o) => o.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "ID možností musí být unikátní", path: ["options"] });
    }
    if (!ids.includes(round.rules.fallbackOptionId)) {
      ctx.addIssue({ code: "custom", message: "fallbackOptionId musí odkazovat na existující možnost", path: ["rules"] });
    }
  });

export const VotingRoundListSchema = z.array(VotingRoundSchema);

export const VoterSchema = z.object({
  id: z.string(),
  displayName: z.string(),
  points: z.number().int().min(0),
  votesCast: z.number().int().min(0),
  joinedAt: IsoDateSchema,
});
export const VoterListSchema = z.array(VoterSchema);

export type VoteOption = z.infer<typeof VoteOptionSchema>;
export type Vote = z.infer<typeof VoteSchema>;
export type RoundRules = z.infer<typeof RoundRulesSchema>;
export type TallyEntry = z.infer<typeof TallyEntrySchema>;
export type RoundResult = z.infer<typeof RoundResultSchema>;
export type VotingRound = z.infer<typeof VotingRoundSchema>;
export type Voter = z.infer<typeof VoterSchema>;
