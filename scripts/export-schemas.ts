/**
 * Vyexportuje Zod schémata datového modelu do JSON Schema (složka /schemas).
 * Hodí se pro validaci dat v jiných nástrojích, editorech (VS Code) a pro externí služby.
 *   npm run schemas
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { AudioConfigSchema, AudioManifestSchema } from "../src/audio";
import { EconomyConfigSchema } from "../src/economy";
import { VisualConfigSchema } from "../src/visual/config";
import { PublishConfigSchema } from "../src/publisher/config";
import { ProductionConfigSchema } from "../src/production-config";
import { IngestionBatchSchema } from "../src/ingestion/types";
import { OperationsConfigSchema } from "../src/operations-config";
import { BudgetLedgerSchema } from "../src/budget/ledger";
import { CommunityConfigSchema } from "../src/community-events/config";
import { StoryLibrarySchema } from "../src/story-library/schema";
import { AnalyticsStoreSchema } from "../src/analytics/schema";
import { DistributionConfigSchema } from "../src/distribution/config";
import { DistributionStoreSchema } from "../src/distribution/schema";
import {
  CharacterListSchema,
  CharacterSchema,
  CommunityEventSchema,
  EpisodeScriptSchema,
  PipelineRunListSchema,
  PipelineRunSchema,
  RoundEvaluationSchema,
  VoterListSchema,
  VotingRoundListSchema,
  VotingRoundSchema,
  WorldStateSchema,
} from "../src/domain";

import { PromoConfigSchema } from "../src/promo";

const OUT = path.resolve("schemas");
const schemas: Record<string, z.ZodType> = {
  "world-state": WorldStateSchema,
  character: CharacterSchema,
  characters: CharacterListSchema,
  "voting-round": VotingRoundSchema,
  "voting-rounds": VotingRoundListSchema,
  voters: VoterListSchema,
  "episode-script": EpisodeScriptSchema,
  "round-evaluation": RoundEvaluationSchema,
  "economy-config": EconomyConfigSchema,
  "audio-config": AudioConfigSchema,
  "audio-manifest": AudioManifestSchema,
  "visual-config": VisualConfigSchema,
  "publish-config": PublishConfigSchema,
  "pipeline-run": PipelineRunSchema,
  "pipeline-runs": PipelineRunListSchema,
  // krok 6: tempo, zdroje hlasů a ceník; formát dávky pro webhook / import
  "production-config": ProductionConfigSchema,
  "ingestion-batch": IngestionBatchSchema,
  // krok 7: rozpočet, zálohy, kontrola kvality, prostředí; evidence útraty
  "operations-config": OperationsConfigSchema,
  "budget-ledger": BudgetLedgerSchema,
  // krok 8: komunitní události, katalog nápadů, analytika
  "community-config": CommunityConfigSchema,
  "community-event": CommunityEventSchema,
  "story-library": StoryLibrarySchema,
  analytics: AnalyticsStoreSchema,
  // krok 9: vícekanálová distribuce – platformy, sloty, CTA; publikační kalendář
  "distribution-config": DistributionConfigSchema,
  distribution: DistributionStoreSchema,
  // krok 15: promo obchodu a sítí
  "promo-config": PromoConfigSchema,
};

await mkdir(OUT, { recursive: true });
for (const [name, schema] of Object.entries(schemas)) {
  const json = { $id: `${name}.schema.json`, ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }) };
  await writeFile(path.join(OUT, `${name}.schema.json`), `${JSON.stringify(json, null, 2)}\n`);
  console.log(`✔ schemas/${name}.schema.json`);
}
