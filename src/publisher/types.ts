import type { EpisodeScript } from "../domain";
import type { PublicationPackage } from "./package";

export interface PublishInput {
  pkg: PublicationPackage;
  episode: EpisodeScript;
  outputRoot: string;
  now: string;
}

export interface PublishOutcome {
  url: string | null;
  externalId: string | null;
  /** Záznam publikace (co se odeslalo / co by se odeslalo), relativně k OUTPUT_DIR. */
  receiptPath: string | null;
  note: string;
  /** Dílčí problémy, které publikaci nezastaví (např. nepovedený náhledový obrázek). */
  warnings: string[];
}

export interface PublisherCheck {
  ok: boolean;
  detail: string;
  /** Co chybí pro živou publikaci (proměnné prostředí, oprávnění…). */
  missing: string[];
}

/**
 * Adapter publikace. Implementace: DryRunPublisher (výchozí, nic nenahrává) a YouTubePublisher.
 * Další platforma (TikTok, vlastní web…) = nová třída s tímto rozhraním + volba v createEpisodePublisher.
 */
export interface EpisodePublisher {
  readonly name: string;
  /** true = bezpečný režim: uloží balíček a záznam, co by se odeslalo, ale nic nikam nenahraje. */
  readonly dryRun: boolean;
  check(): Promise<PublisherCheck>;
  publish(input: PublishInput): Promise<PublishOutcome>;
}
