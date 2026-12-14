import { z } from "zod";

const Price = z.number().min(0);

/**
 * Ceník pro odhad nákladů dílu (config/production.json › costs).
 * Ceny jsou orientační – uprav je podle svého tarifu; report vždy ukazuje i jednotky (tokeny, znaky, sekundy).
 */
export const CostsConfigSchema = z.object({
  currency: z.string().min(1).max(8),
  claude: z.object({
    prices: z.record(z.string(), z.object({ inputPerMTok: Price, outputPerMTok: Price })).describe("Cena za milion tokenů podle modelu"),
    estimate: z.object({
      inputTokens: z.number().int().min(0).describe("Odhad vstupních tokenů na díl (prompt: bible, postavy, kronika)"),
      outputTokens: z.number().int().min(0).describe("Odhad výstupních tokenů na díl (scénář ~8 min)"),
    }),
  }),
  tts: z.record(z.string(), z.object({ perThousandChars: Price })).describe("Cena za 1000 znaků podle TTS poskytovatele (mock = 0)"),
  images: z.object({ perImage: Price }).describe("Cena za vygenerovaný obrázek (gpt-image); knihovna a zástupné obrázky = 0"),
  render: z.object({
    perMinute: Price.describe("Cena minuty renderu (CPU runneru); lokálně 0"),
    estimateSecPerVideoSec: z.number().min(0).describe("Odhad: kolik sekund renderu na 1 s videa"),
  }),
});

export type CostsConfig = z.infer<typeof CostsConfigSchema>;
