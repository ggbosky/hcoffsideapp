import type { AudioManifest } from "../audio/manifest";
import type { SpeechEstimate } from "../audio/studio";
import type { CostsConfig } from "../reporting/config";
import { claudePrice, tokenCost } from "../reporting/episode-report";

/*
 * Odhady a skutečné náklady placených kroků podle ceníku (config/production.json › costs).
 * Stejný ceník používá přehled dílu (krok 6), takže čísla v rozpočtu a v reportu sedí.
 */

export interface CostEstimate {
  /** null = cena není v ceníku. */
  amount: number | null;
  quantity: number;
  unit: string;
  provider: string;
  note: string;
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Scénář (Claude): odhad tokenů z ceníku × cena modelu. */
export function estimateLlm(costs: CostsConfig, model: string): CostEstimate {
  const { inputTokens, outputTokens } = costs.claude.estimate;
  return {
    amount: tokenCost(claudePrice(costs, model), inputTokens, outputTokens),
    quantity: inputTokens + outputTokens,
    unit: "tokeny",
    provider: model,
    note: `odhad ${inputTokens} vstupních + ${outputTokens} výstupních tokenů`,
  };
}

/** Skutečná cena scénáře ze zaznamenané spotřeby tokenů. */
export function actualLlm(costs: CostsConfig, model: string | null, usage: { inputTokens: number; outputTokens: number }): CostEstimate {
  return {
    amount: tokenCost(claudePrice(costs, model), usage.inputTokens, usage.outputTokens),
    quantity: usage.inputTokens + usage.outputTokens,
    unit: "tokeny",
    provider: model ?? "claude",
    note: `${usage.inputTokens} vstupních + ${usage.outputTokens} výstupních tokenů`,
  };
}

const ttsPrice = (costs: CostsConfig, provider: string) => costs.tts[provider]?.perThousandChars;

/** Hlasy (TTS): znaky k namluvení × cena; s `cacheAware` jen klipy, které ještě nejsou v cache. */
export function estimateTts(costs: CostsConfig, provider: string, speech: SpeechEstimate, cacheAware: boolean): CostEstimate {
  const chars = cacheAware ? speech.uncachedChars : speech.chars;
  const price = ttsPrice(costs, provider);
  return {
    amount: price === undefined ? null : round4((chars / 1000) * price),
    quantity: chars,
    unit: "znaky",
    provider,
    note: cacheAware
      ? `${speech.uncachedClips} z ${speech.clips} klipů k namluvení (${speech.chars - speech.uncachedChars} znaků z cache)`
      : `${speech.clips} klipů, ${speech.chars} znaků`,
  };
}

/** Skutečná cena hlasů: nově namluvené (ne z cache) klipy z audio-manifestu. */
export function actualTts(costs: CostsConfig, manifest: AudioManifest): CostEstimate {
  const cues = [...manifest.tracks.dialogue, ...manifest.tracks.narration];
  const fresh = cues.filter((c) => !c.cached);
  const chars = fresh.reduce((s, c) => s + c.text.length, 0);
  const price = ttsPrice(costs, manifest.provider);
  return {
    amount: manifest.silent ? 0 : price === undefined ? null : round4((chars / 1000) * price),
    quantity: chars,
    unit: "znaky",
    provider: manifest.provider,
    note: `${fresh.length} nově namluvených klipů z ${cues.length}`,
  };
}

/** Obrázky: horní odhad = limit nových obrázků za render (skutečně jich bývá méně – knihovna, cache). */
export function estimateImages(costs: CostsConfig, maxPerRun: number): CostEstimate {
  return {
    amount: round4(maxPerRun * costs.images.perImage),
    quantity: maxPerRun,
    unit: "obrázky",
    provider: "generátor",
    note: `nejvýš ${maxPerRun} nových obrázků za render`,
  };
}

export function actualImages(costs: CostsConfig, generated: number, provider: string): CostEstimate {
  return { amount: round4(generated * costs.images.perImage), quantity: generated, unit: "obrázky", provider, note: `${generated} nově vygenerovaných obrázků` };
}
