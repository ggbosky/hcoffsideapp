import type { AppConfig } from "../config";
import { DryRunPublisher } from "./dry-run";
import type { EpisodePublisher } from "./types";
import { YouTubePublisher } from "./youtube";

export * from "./chapters";
export * from "./clips";
export * from "./config";
export * from "./dry-run";
export * from "./metadata";
export * from "./package";
export * from "./quality";
export * from "./timeline";
export * from "./types";
export * from "./youtube";
export * from "./youtube-resource";

/**
 * Publisher podle režimu: DRY_RUN=true (výchozí) → DryRunPublisher, nic se nenahrává.
 * Živá publikace jen s DRY_RUN=false; `forceDryRun` ji může jednorázově vypnout (např. CLI --dry-run).
 */
export function createEpisodePublisher(config: AppConfig, opts: { forceDryRun?: boolean } = {}): EpisodePublisher {
  const { publish } = config;
  if (publish.dryRun || opts.forceDryRun) return new DryRunPublisher(publish.settings);
  switch (publish.target) {
    case "youtube":
      return new YouTubePublisher(publish.youtube, publish.settings);
  }
}
