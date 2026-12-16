import { existsSync } from "node:fs";
import path from "node:path";
import { loadAudioConfig, type AudioConfig } from "./audio/config";
import { loadEconomyConfig, type EconomyConfig } from "./economy/config";
import { resolveEnvironment, type ResolvedEnvironment } from "./environment";
import { loadCommunityConfig, type CommunityConfig } from "./community-events/config";
import { loadDistributionConfig, type DistributionConfig } from "./distribution/config";
import { loadPromoConfig, promoCardRows, promoLines, type PromoConfig } from "./promo";
import { loadOperationsConfig, type OperationsConfig } from "./operations-config";
import { loadStoryLibrary, type StoryLibrary } from "./story-library/schema";
import { loadProductionConfig, type ProductionConfig } from "./production-config";
import { loadPublishConfig, type PublishConfig } from "./publisher/config";
import { loadVisualConfig, type VisualConfig } from "./visual/config";

// Načti .env, pokud existuje (Node >= 22, bez externí závislosti). Existující proměnné se nepřepisují.
if (existsSync(".env")) process.loadEnvFile(".env");

export type GeneratorMode = "auto" | "claude" | "template";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AppConfig {
  /** Prostředí běhu (APP_ENV): dev | test | staging | prod – vlastní data, výstupy a pravidla. */
  environment: ResolvedEnvironment;
  port: number;
  dataDir: string;
  seedDir: string;
  outputDir: string;
  scriptGenerator: GeneratorMode;
  fallbackOnError: boolean;
  claude: {
    model: string;
    effort: Effort;
    maxTokens: number;
    /** true, pokud je v prostředí API klíč nebo token. */
    hasCredentials: boolean;
  };
  /** Bodová ekonomika z config/economy.json (cesta: ECONOMY_CONFIG). */
  economy: EconomyConfig;
  /** Jak často server kontroluje kola po termínu (s); 0 = automatické uzavírání vypnuto. */
  autoCloseCheckSec: number;
  /** Zvukové studio z config/audio.json (cesta: AUDIO_CONFIG). */
  audio: AudioConfig;
  tts: {
    /** auto = ElevenLabs, je-li klíč; jinak Piper (offline české hlasy), je-li stažený; jinak mock (tiché klipy). */
    provider: "auto" | "elevenlabs" | "gemini" | "piper" | "mock";
    /** Klíč Google Gemini (GEMINI_API_KEY) – hlas Puck. */
    geminiApiKey: string | null;
    elevenLabsApiKey: string | null;
    /** Složka s Piper TTS (PIPER_DIR, jinak audio.tts.piper.dir). */
    piperDir: string;
  };
  /** Vizuální vrstva a střižna z config/visual.json (cesta: VISUAL_CONFIG). */
  visual: VisualConfig;
  images: {
    /** auto = OpenAI, je-li OPENAI_API_KEY; local = jen knihovna + zástupné obrázky. */
    /** gemini = Google Gemini (GEMINI_API_KEY) – jen výslovně, protože obrázky jsou placené. */
    provider: "auto" | "local" | "openai" | "gemini";
    openAiApiKey: string | null;
    /** Vizuální knihovna (pozadí, postavy). */
    assetsDir: string;
  };
  render: {
    /** Cesta k FFmpeg; null = ffmpeg-static nebo ffmpeg v PATH. */
    ffmpegPath: string | null;
    /** Kolik segmentů renderovat souběžně; null = automaticky podle počtu jader. */
    jobs: number | null;
  };
  /** Publikace a automatizace (config/publish.json + proměnné prostředí). */
  publish: {
    /** true (výchozí) = nic se nenahrává, jen se uloží balíček a záznam, co by se odeslalo. */
    dryRun: boolean;
    /** Cílová platforma pro živou publikaci (DRY_RUN=false). */
    target: "youtube";
    settings: PublishConfig;
    youtube: {
      clientId: string | null;
      clientSecret: string | null;
      refreshToken: string | null;
    };
  };
  /** Ladění produkce (krok 6): tempo a délka, zdroje hlasů, ceník – config/production.json. */
  production: ProductionConfig;
  /** Provoz a odolnost (krok 7): rozpočet, zálohy, kontrola kvality – config/operations.json. */
  operations: OperationsConfig;
  /** Komunitní smyčka (krok 8): výzvy, hlasování o detailech, nápady diváků – config/community.json. */
  community: CommunityConfig;
  /** Promo obchodu a sítí (config/promo.json; null = vypnuto). */
  promo: PromoConfig | null;
  /** Vícekanálová distribuce a publikační kalendář (krok 9) – config/distribution.json. */
  distribution: DistributionConfig;
  /** Katalog nápadů pro další díly (krok 8) – config/story-library.json. */
  storyLibrary: StoryLibrary;
  ingest: {
    /** Sdílený klíč pro POST /api/ingest/webhook (hlavička X-Ingest-Token); null = webhook vypnutý. */
    webhookToken: string | null;
  };
  automation: {
    /** Jak často server sám posouvá pipeline (s); 0 = vypnuto. */
    autoRunSec: number;
    /** Kdo spouští běh (zapisuje se do historie): cli | ui | scheduler | ci. */
    trigger: string | null;
  };
}

/** Pravda/nepravda z proměnné prostředí (true/1/yes/ano). */
function bool(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (!raw) return fallback;
  if (["true", "1", "yes", "ano", "on"].includes(raw)) return true;
  if (["false", "0", "no", "ne", "off"].includes(raw)) return false;
  throw new Error(`Proměnná ${key} musí být true/false (je "${env[key]}")`);
}

type Env = Record<string, string | undefined>;

function int(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Proměnná ${key} musí být číslo (je "${raw}")`);
  return n;
}

function oneOf<T extends string>(env: Env, key: string, allowed: readonly T[], fallback: T): T {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  if (!(allowed as readonly string[]).includes(raw)) {
    throw new Error(`Proměnná ${key} musí být jedna z: ${allowed.join(", ")} (je "${raw}")`);
  }
  return raw as T;
}

export function loadConfig(env: Env = process.env): AppConfig {
  const operations = loadOperationsConfig(path.resolve(env.OPERATIONS_CONFIG ?? "./config/operations.json"));
  const environment = resolveEnvironment(env.APP_ENV, operations.environments);
  applyOperationsOverrides(env, operations, environment.budgetScale);
  const dataDir = path.resolve(env.DATA_DIR?.trim() || environment.dataDir);
  const visual = loadVisualConfig(path.resolve(env.VISUAL_CONFIG ?? "./config/visual.json"));
  // VIDEO_QUALITY=draft: rychlý render v malém rozlišení (CI smoke test, kontrola střihu) – stejná délka a časování.
  if (oneOf(env, "VIDEO_QUALITY", ["full", "draft"] as const, "full") === "draft") {
    visual.video = { ...visual.video, width: 640, height: 360, fps: 12, crf: 30, preset: "ultrafast", supersample: 1 };
    visual.profiles = {
      "16:9": { ...visual.profiles["16:9"], width: 640, height: 360 },
      "9:16": { ...visual.profiles["9:16"], width: 360, height: 640 },
    };
  }
  const audio = loadAudioConfig(path.resolve(env.AUDIO_CONFIG ?? "./config/audio.json"));
  const production = loadProductionConfig(path.resolve(env.PRODUCTION_CONFIG ?? "./config/production.json"));
  const enforce = oneOf(env, "PACING_ENFORCE", ["", "warn", "block"] as const, "");
  if (enforce) production.pacing.enforce = enforce;

  // Prostředí bez placených API (test): vždy offline režim, i když jsou v .env klíče.
  let scriptGenerator = oneOf(env, "SCRIPT_GENERATOR", ["auto", "claude", "template"] as const, "auto");
  let ttsProvider = oneOf(env, "TTS_PROVIDER", ["auto", "elevenlabs", "gemini", "piper", "mock"] as const, "auto");
  let imageProvider = oneOf(env, "IMAGE_PROVIDER", ["auto", "local", "openai", "gemini"] as const, "auto");
  if (!environment.paidApis) {
    if (scriptGenerator !== "template") environment.notes.push(`scénář: šablona místo ${scriptGenerator}`);
    // Piper je zdarma a offline – zůstane jen, když ho prostředí výslovně chce.
    if (ttsProvider !== "mock" && ttsProvider !== "piper") environment.notes.push(`hlasy: mock místo ${ttsProvider}`);
    if (imageProvider !== "local") environment.notes.push(`obrázky: knihovna místo ${imageProvider}`);
    scriptGenerator = "template";
    if (ttsProvider !== "piper") ttsProvider = "mock";
    imageProvider = "local";
  }
  const community = loadCommunityConfig(path.resolve(env.COMMUNITY_CONFIG?.trim() || "./config/community.json"));
  const promo = loadPromoConfig(path.resolve(env.PROMO_CONFIG?.trim() || "./config/promo.json"));
  const distribution = loadDistributionConfig(path.resolve(env.DISTRIBUTION_CONFIG?.trim() || "./config/distribution.json"));
  const storyLibrary = loadStoryLibrary(path.resolve(env.STORY_LIBRARY?.trim() || community.library.file));
  // Promo se rozdělí do konfigurací, které ho používají (vypravěč, video, popisky).
  if (promo) {
    audio.narration.promoSentence = promo.spoken;
    distribution.promo = { long: promoLines(promo, "long"), short: promoLines(promo, "short") };
    visual.promo = promo.endCardSec > 0 ? { heading: promo.heading, pitch: `${promo.store.name}: ${promo.store.pitch}`, sec: promo.endCardSec, rows: promoCardRows(promo) } : null;
  }
  const dryRun = bool(env, "DRY_RUN", true);
  if (!dryRun && !environment.allowLivePublish) {
    throw new Error(
      `Živá publikace (DRY_RUN=false) není v prostředí „${environment.name}“ povolená – jen tam, kde má profil allowLivePublish (výchozí prod: APP_ENV=prod).`,
    );
  }
  return {
    environment,
    port: int(env, "PORT", 3000),
    dataDir,
    seedDir: path.resolve(env.SEED_DIR ?? "./data/seed"),
    outputDir: path.resolve(env.OUTPUT_DIR?.trim() || path.join(dataDir, "output")),
    scriptGenerator,
    fallbackOnError: (env.SCRIPT_FALLBACK_ON_ERROR ?? "true").toLowerCase() !== "false",
    claude: {
      model: env.CLAUDE_MODEL?.trim() || "claude-opus-5-5",
      effort: oneOf(env, "CLAUDE_EFFORT", ["low", "medium", "high", "xhigh", "max"] as const, "medium"),
      maxTokens: int(env, "CLAUDE_MAX_TOKENS", 32000),
      hasCredentials: Boolean(env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()),
    },
    economy: loadEconomyConfig(path.resolve(env.ECONOMY_CONFIG ?? "./config/economy.json")),
    autoCloseCheckSec: int(env, "AUTO_CLOSE_CHECK_SEC", 60),
    audio,
    tts: {
      provider: ttsProvider,
      elevenLabsApiKey: env.ELEVENLABS_API_KEY?.trim() || null,
      geminiApiKey: env.GEMINI_API_KEY?.trim() || null,
      piperDir: path.resolve(env.PIPER_DIR?.trim() || audio.tts.piper.dir),
    },
    visual,
    images: {
      provider: imageProvider,
      openAiApiKey: env.OPENAI_API_KEY?.trim() || null,
      assetsDir: path.resolve(env.VISUAL_ASSETS_DIR ?? visual.assets.dir),
    },
    render: {
      ffmpegPath: env.FFMPEG_PATH?.trim() || null,
      jobs: env.FFMPEG_JOBS?.trim() ? Math.max(1, Number.parseInt(env.FFMPEG_JOBS, 10) || 1) : null,
    },
    publish: {
      dryRun,
      target: oneOf(env, "PUBLISHER", ["youtube"] as const, "youtube"),
      settings: withPromo(loadPublishConfig(path.resolve(env.PUBLISH_CONFIG ?? "./config/publish.json")), promo),
      youtube: {
        clientId: env.YOUTUBE_CLIENT_ID?.trim() || null,
        clientSecret: env.YOUTUBE_CLIENT_SECRET?.trim() || null,
        refreshToken: env.YOUTUBE_REFRESH_TOKEN?.trim() || null,
      },
    },
    production,
    operations,
    community,
    promo,
    distribution,
    storyLibrary,
    ingest: { webhookToken: env.INGEST_WEBHOOK_TOKEN?.trim() || null },
    automation: {
      autoRunSec: int(env, "PIPELINE_AUTORUN_SEC", 0),
      trigger: env.PIPELINE_TRIGGER?.trim() || (env.GITHUB_ACTIONS === "true" ? "ci" : null),
    },
  };
}

/**
 * Proměnné prostředí nad config/operations.json: BUDGET_MODE, BUDGET_EPISODE_USD, BUDGET_DAILY_USD,
 * QUALITY_GATE, SNAPSHOTS. Stropy z konfigurace se nejdřív vynásobí `budgetScale` profilu prostředí;
 * hodnoty z proměnných se už nenásobí (platí přesně, jak jsou zadané).
 */
function applyOperationsOverrides(env: Env, ops: OperationsConfig, scale: number): void {
  const b = ops.budget;
  if (scale !== 1) {
    for (const group of [b.perEpisode, b.daily]) {
      for (const key of Object.keys(group) as (keyof typeof group)[]) {
        const v = group[key];
        if (v !== null) group[key] = Math.round(v * scale * 10_000) / 10_000;
      }
    }
  }
  b.mode = oneOf(env, "BUDGET_MODE", ["off", "fallback", "block"] as const, b.mode);
  const usd = (key: string): number | null | undefined => {
    const raw = env[key]?.trim();
    if (!raw) return undefined;
    if (["none", "null", "off", "-"].includes(raw.toLowerCase())) return null;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Proměnná ${key} musí být nezáporné číslo nebo „none“ (je "${raw}")`);
    return n;
  };
  const ep = usd("BUDGET_EPISODE_USD");
  if (ep !== undefined) b.perEpisode.totalUsd = ep;
  const day = usd("BUDGET_DAILY_USD");
  if (day !== undefined) b.daily.totalUsd = day;
  ops.qualityGate.enforce = oneOf(env, "QUALITY_GATE", ["off", "warn", "block"] as const, ops.qualityGate.enforce);
  ops.snapshots.enabled = bool(env, "SNAPSHOTS", ops.snapshots.enabled);
}

/** Odkazy na obchod a sítě do popisu YouTube. */
function withPromo<T extends { metadata: { promoLines?: string[] } }>(settings: T, promo: PromoConfig | null): T {
  return promo ? { ...settings, metadata: { ...settings.metadata, promoLines: promoLines(promo, "long") } } : settings;
}
