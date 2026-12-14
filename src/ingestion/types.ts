import { z } from "zod";
import { OptionIdSchema } from "../domain";

/*
 * Dávka hlasů a interakcí z reálného světa. Jeden formát pro webhook, soubor/export, HTTP endpoint
 * i ruční zadání. Může nést:
 *  - souhrnná čísla (votes / interactions) – typicky z sociální sítě, kde nejsou jednotliví uživatelé:
 *      mode "cumulative" = aktuální SOUČTY za kolo (opakovaný import započte jen rozdíl, oprava dolů ubere),
 *      mode "delta"      = PŘÍRŮSTEK od minula,
 *  - jednotlivé události (events) – vlastní web/API se známým uživatelem: hlas, like, komentář…
 */

const Count = z.coerce.number().int().min(0);

export const IngestionEventSchema = z.object({
  id: z.string().trim().min(1).max(128).describe("ID události u zdroje – klíč idempotence"),
  // Typ a možnost se ověřují až při započtení – neplatná událost se odmítne sama, zbytek dávky projde.
  type: z.string().trim().toLowerCase().min(1).max(32).describe("vote | like | comment | share | follow …"),
  userId: z.string().trim().min(1).max(64),
  optionId: z.string().trim().toUpperCase().max(8).optional(),
  boost: z.coerce.number().int().min(0).optional(),
  displayName: z.string().trim().max(64).optional(),
  note: z.string().trim().max(500).optional(),
});

export const IngestionBatchSchema = z.object({
  source: z.string().trim().toLowerCase().regex(/^[a-z0-9_-]+$/, "Zdroj: malá písmena, číslice, - a _").optional(),
  batchId: z.string().trim().min(1).max(128).optional().describe("ID dávky – stejná dávka se nezapočte dvakrát"),
  roundId: z.string().optional().describe("Kolo; chybí-li, použije se aktivní kolo"),
  collectedAt: z.string().optional(),
  mode: z.enum(["cumulative", "delta"]).default("cumulative"),
  votes: z.record(OptionIdSchema, Count).default({}),
  interactions: z.record(z.string().regex(/^[a-z_]+$/), Count).default({}),
  events: z.array(IngestionEventSchema).default([]),
  note: z.string().trim().max(500).optional(),
});

export type IngestionEvent = z.infer<typeof IngestionEventSchema>;
export type IngestionBatch = z.infer<typeof IngestionBatchSchema>;
export type IngestionBatchInput = z.input<typeof IngestionBatchSchema>;

/**
 * Zdroj dávek. Implementace jen ČTE a normalizuje data – přepočet na body a zápis do kasy
 * dělá jednotně `ingestBatch` (ingestion/engine.ts) podle vah z config/economy.json.
 */
export interface VotesIngestionProvider {
  readonly name: string;
  readonly kind: "webhook-file" | "manual";
  /** Vrátí dávky připravené k započtení (normalizované a zvalidované). */
  collect(): Promise<IngestionBatch[]>;
}

/** Názvy metrik z exportů sítí → typy interakcí z economy.json. */
export const METRIC_ALIASES: Record<string, string> = {
  like: "like",
  likes: "like",
  reactions: "like",
  hearts: "like",
  favorites: "like",
  comment: "comment",
  comments: "comment",
  replies: "comment",
  share: "share",
  shares: "share",
  reposts: "share",
  retweets: "share",
  saves: "share",
  follow: "follow",
  follows: "follow",
  followers: "follow",
  new_followers: "follow",
  newfollowers: "follow",
  subscribers: "follow",
  subscribers_gained: "follow",
  subscribersgained: "follow",
};

/** Klíče, pod kterými exporty nesou výsledky ankety (hlasy pro možnosti A–D). */
export const VOTE_KEYS = ["votes", "poll", "poll_results", "pollresults", "options"];
