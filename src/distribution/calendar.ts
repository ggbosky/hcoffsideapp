import type { AspectRatio, EpisodeScript } from "../domain";
import { episodeFormat } from "../domain";
import type { ClipsManifest } from "../clips";
import type { DistributionAsset, DistributionConfig, PlatformConfig, PlatformId } from "./config";
import type { DistributionEntry, DistributionStatus } from "./schema";

/*
 * Publikační kalendář – ČISTÉ funkce: které výstupy dílu jdou na kterou platformu,
 * jejich připravenost a nejbližší volný publikační slot (v časovém pásmu seriálu).
 */

export interface AssetSource {
  asset: DistributionAsset;
  aspect: AspectRatio;
  file: string | null;
  durationSec: number | null;
  blockers: string[];
}

/** Výstupy, které z dílu vzniknou: hlavní video podle formátu + svislá upoutávka k hlavnímu dílu. */
export function assetsForEpisode(episode: Pick<EpisodeScript, "id" | "format" | "video">, clips: ClipsManifest | null): AssetSource[] {
  const v = episode.video;
  const format = episodeFormat(episode);
  const mainAspect = v?.aspect ?? (format === "daily_short" ? "9:16" : "16:9");
  const main: AssetSource = {
    asset: format,
    aspect: mainAspect,
    file: v?.full?.path ?? null,
    durationSec: v?.full?.durationSeconds ?? null,
    blockers: v?.full ? [] : [`Chybí video – npm run cli -- video ${episode.id}`],
  };
  if (format === "daily_short") return [main];

  // Upoutávka 9:16: celý díl na výšku (varianta), jinak nejlepší svislý klip.
  const variant = v?.variants?.find((x) => x.aspect === "9:16" && x.full);
  const vertical = (clips?.clips ?? []).filter((c) => c.files.vertical);
  const clip = vertical.find((c) => c.kind === "vote") ?? vertical.find((c) => c.kind === "humor") ?? vertical[0];
  const teaser: AssetSource = clip
    ? { asset: "teaser", aspect: "9:16", file: clip.files.vertical, durationSec: clip.durationSeconds, blockers: [] }
    : variant
      ? { asset: "teaser", aspect: "9:16", file: variant.full!.path, durationSec: variant.full!.durationSeconds, blockers: [] }
      : {
          asset: "teaser",
          aspect: "9:16",
          file: null,
          durationSec: null,
          blockers: [`Chybí svislá verze – npm run cli -- clips ${episode.id} (klip 9:16) nebo video ${episode.id} --format 9:16`],
        };
  return [main, teaser];
}

/** Proč výstup na platformu nejde (poměr stran, délka, chybějící soubor). */
export function platformBlockers(src: AssetSource, platform: PlatformConfig): string[] {
  const out = [...src.blockers];
  if (platform.aspect && src.aspect !== platform.aspect) out.push(`${platform.label} vyžaduje ${platform.aspect}, video je ${src.aspect}.`);
  if (platform.maxDurationSec && src.durationSec && src.durationSec > platform.maxDurationSec + 0.5) {
    out.push(`${platform.label} přijme nejvýš ${platform.maxDurationSec} s, video má ${Math.round(src.durationSec)} s.`);
  }
  return out;
}

/** Na které platformy výstup patří (povolené, přijímají daný výstup). */
export function platformsFor(config: DistributionConfig, asset: DistributionAsset): [PlatformId, PlatformConfig][] {
  return (Object.entries(config.platforms) as [PlatformId, PlatformConfig][]).filter(([, p]) => p.enabled && p.accepts.includes(asset));
}

export const entryId = (episodeId: string, platform: PlatformId, asset: DistributionAsset) => `${episodeId}:${platform}:${asset}`;

// ── přechody stavů ───────────────────────────────────────────────────────────

const ALLOWED: Record<DistributionStatus, DistributionStatus[]> = {
  prepared: ["scheduled", "published", "skipped"],
  scheduled: ["prepared", "published", "skipped", "scheduled"],
  skipped: ["prepared"],
  published: [],
};
export const canTransition = (from: DistributionStatus, to: DistributionStatus) => ALLOWED[from].includes(to);

// ── časové sloty ────────────────────────────────────────────────────────────

function zoned(tz: string, ms: number) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
  }).formatToParts(new Date(ms));
  const g = (t: string) => parts.find((p) => p.type === t)!.value;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(g("weekday"));
  return { y: Number(g("year")), m: Number(g("month")), d: Number(g("day")), h: Number(g("hour")), mi: Number(g("minute")), s: Number(g("second")), weekday };
}

const offsetMs = (tz: string, ms: number) => {
  const z = zoned(tz, ms);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(ms / 1000) * 1000;
};

/** Místní čas v pásmu `tz` → UTC (ms), správně i přes letní čas. */
export function zonedToUtc(tz: string, y: number, m: number, d: number, h: number, mi: number): number {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let utc = guess - offsetMs(tz, guess);
  const again = offsetMs(tz, utc);
  if (guess - again !== utc) utc = guess - again;
  return utc;
}

/** Místní datum a čas pro výpis („po 15. 12. 18:00“). */
export function formatLocal(tz: string, iso: string): string {
  const z = zoned(tz, Date.parse(iso));
  const day = ["ne", "po", "út", "st", "čt", "pá", "so"][z.weekday];
  return `${day} ${z.d}. ${z.m}. ${String(z.h).padStart(2, "0")}:${String(z.mi).padStart(2, "0")}`;
}

/**
 * Nejbližší volný slot platformy: dny `weekdays`, časy `slots` (+ `offsetMinutes`), nejdřív `now + leadMinutes`,
 * a ne ve stejný okamžik jako jiný naplánovaný výstup na téže platformě.
 */
export function nextFreeSlot(
  config: Pick<DistributionConfig, "timezone" | "leadMinutes" | "horizonDays">,
  platform: Pick<PlatformConfig, "slots" | "weekdays" | "offsetMinutes">,
  taken: string[],
  now: string,
  notBefore?: string | null,
): string | null {
  const tz = config.timezone;
  const earliest = Math.max(Date.parse(now) + config.leadMinutes * 60_000, notBefore ? Date.parse(notBefore) : 0);
  const busy = new Set(taken.map((t) => Date.parse(t)));
  const start = zoned(tz, Date.parse(now));
  const slots = [...platform.slots].sort();
  for (let day = 0; day <= config.horizonDays; day++) {
    // Kalendářní den v místním čase (poledne → bez problémů s přechodem času).
    const noon = zonedToUtc(tz, start.y, start.m, start.d, 12, 0) + day * 86_400_000;
    const z = zoned(tz, noon);
    if (!platform.weekdays.includes(z.weekday)) continue;
    for (const slot of slots) {
      const [h, mi] = slot.split(":").map(Number) as [number, number];
      const at = zonedToUtc(tz, z.y, z.m, z.d, h, mi) + platform.offsetMinutes * 60_000;
      if (at < earliest || busy.has(at)) continue;
      return new Date(at).toISOString();
    }
  }
  return null;
}

/** Řazení kalendáře: naplánované podle času, pak připravené, zveřejněné, vynechané. */
export function sortEntries(entries: DistributionEntry[]): DistributionEntry[] {
  const rank: Record<DistributionStatus, number> = { scheduled: 0, prepared: 1, published: 2, skipped: 3 };
  return [...entries].sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      (a.scheduledAt ?? a.publishedAt ?? "").localeCompare(b.scheduledAt ?? b.publishedAt ?? "") ||
      b.episodeNumber - a.episodeNumber ||
      a.platform.localeCompare(b.platform),
  );
}
