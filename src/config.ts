import { existsSync } from "node:fs";
import path from "node:path";
import { loadAudioConfig, type AudioConfig } from "./audio/config";
import { loadEconomyConfig, type EconomyConfig } from "./economy/config";
import { loadProductionConfig, type ProductionConfig } from "./production-config";
import { loadPublishConfig, type PublishConfig } from "./publisher/config";
import { loadVisualConfig, type VisualConfig } from "./visual/config";

// Načti .env, pokud existuje (Node >= 22, bez externí závislosti). Existující proměnné se nepřepisují.
if (existsSync(".env")) process.loadEnvFile(".env");

export type GeneratorMode = "auto" | "claude" | "template";
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AppConfig {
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
    /** auto = ElevenLabs, je-li klíč; jinak mock (tiché klipy). */
    provider: "auto" | "elevenlabs" | "mock";
    elevenLabsApiKey: string | null;
  };
  /** Vizuální vrstva a střižna z config/visual.json (cesta: VISUAL_CONFIG). */
  visual: VisualConfig;
  images: {
    /** auto = OpenAI, je-li OPENAI_API_KEY; local = jen knihovna + zástupné obrázky. */
    provider: "auto" | "local" | "openai";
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
  const dataDir = path.resolve(env.DATA_DIR ?? "./data/runtime");
  const visual = loadVisualConfig(path.resolve(env.VISUAL_CONFIG ?? "./config/visual.json"));
  // VIDEO_QUALITY=draft: rychlý render v malém rozlišení (CI smoke test, kontrola střihu) – stejná délka a časování.
  if (oneOf(env, "VIDEO_QUALITY", ["full", "draft"] as const, "full") === "draft") {
    visual.video = { ...visual.video, width: 640, height: 360, fps: 12, crf: 30, preset: "ultrafast", supersample: 1 };
  }
  const production = loadProductionConfig(path.resolve(env.PRODUCTION_CONFIG ?? "./config/production.json"));
  const enforce = oneOf(env, "PACING_ENFORCE", ["", "warn", "block"] as const, "");
  if (enforce) production.pacing.enforce = enforce;
  return {
    port: int(env, "PORT", 3000),
    dataDir,
    seedDir: path.resolve(env.SEED_DIR ?? "./data/seed"),
    outputDir: path.resolve(env.OUTPUT_DIR ?? path.join(dataDir, "output")),
    scriptGenerator: oneOf(env, "SCRIPT_GENERATOR", ["auto", "claude", "template"] as const, "auto"),
    fallbackOnError: (env.SCRIPT_FALLBACK_ON_ERROR ?? "true").toLowerCase() !== "false",
    claude: {
      model: env.CLAUDE_MODEL?.trim() || "claude-opus-5-5",
      effort: oneOf(env, "CLAUDE_EFFORT", ["low", "medium", "high", "xhigh", "max"] as const, "medium"),
      maxTokens: int(env, "CLAUDE_MAX_TOKENS", 32000),
      hasCredentials: Boolean(env.ANTHROPIC_API_KEY?.trim() || env.ANTHROPIC_AUTH_TOKEN?.trim()),
    },
    economy: loadEconomyConfig(path.resolve(env.ECONOMY_CONFIG ?? "./config/economy.json")),
    autoCloseCheckSec: int(env, "AUTO_CLOSE_CHECK_SEC", 60),
    audio: loadAudioConfig(path.resolve(env.AUDIO_CONFIG ?? "./config/audio.json")),
    tts: {
      provider: oneOf(env, "TTS_PROVIDER", ["auto", "elevenlabs", "mock"] as const, "auto"),
      elevenLabsApiKey: env.ELEVENLABS_API_KEY?.trim() || null,
    },
    visual,
    images: {
      provider: oneOf(env, "IMAGE_PROVIDER", ["auto", "local", "openai"] as const, "auto"),
      openAiApiKey: env.OPENAI_API_KEY?.trim() || null,
      assetsDir: path.resolve(env.VISUAL_ASSETS_DIR ?? visual.assets.dir),
    },
    render: {
      ffmpegPath: env.FFMPEG_PATH?.trim() || null,
      jobs: env.FFMPEG_JOBS?.trim() ? Math.max(1, Number.parseInt(env.FFMPEG_JOBS, 10) || 1) : null,
    },
    publish: {
      dryRun: bool(env, "DRY_RUN", true),
      target: oneOf(env, "PUBLISHER", ["youtube"] as const, "youtube"),
      settings: loadPublishConfig(path.resolve(env.PUBLISH_CONFIG ?? "./config/publish.json")),
      youtube: {
        clientId: env.YOUTUBE_CLIENT_ID?.trim() || null,
        clientSecret: env.YOUTUBE_CLIENT_SECRET?.trim() || null,
        refreshToken: env.YOUTUBE_REFRESH_TOKEN?.trim() || null,
      },
    },
    production,
    ingest: { webhookToken: env.INGEST_WEBHOOK_TOKEN?.trim() || null },
    automation: {
      autoRunSec: int(env, "PIPELINE_AUTORUN_SEC", 0),
      trigger: env.PIPELINE_TRIGGER?.trim() || (env.GITHUB_ACTIONS === "true" ? "ci" : null),
    },
  };
}
