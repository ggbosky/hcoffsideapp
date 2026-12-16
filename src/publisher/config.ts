import { readFileSync } from "node:fs";
import { z } from "zod";

/** Konfigurace automatizace a publikace (config/publish.json; jiná cesta: PUBLISH_CONFIG). */
export const PublishConfigSchema = z.object({
  $schema: z.string().optional(),
  pipeline: z.object({
    requireApproval: z.boolean().describe("Před publikací je nutné schválení (doporučeno vždy, u živého režimu povinné)"),
    maxAttempts: z.number().int().min(1).max(20).describe("Kolikrát plánovač sám zopakuje selhaný krok, než čeká na ruční retry"),
    lockStaleMinutes: z.number().int().min(1).describe("Zámek běhu starší než tolik minut se považuje za opuštěný"),
  }),
  metadata: z.object({
    titleTemplate: z.string().describe("Proměnné: {title} {series} {n} {hook}"),
    language: z.string().min(2),
    baseTags: z.array(z.string()),
    hashtags: z.array(z.string().regex(/^#\S+$/)).max(15),
    voteUrl: z.string().url().nullable().describe("Kam posílat fanoušky hlasovat (null = do komentářů)"),
    footer: z.string().describe("Patička popisu – např. informace o AI tvorbě"),
    promoLines: z.array(z.string()).default([]).describe("Odkazy na obchod a sítě (doplní se z config/promo.json)"),
  }),
  chapters: z.object({
    minChapterSec: z.number().min(10).describe("YouTube: kapitola musí mít aspoň 10 s"),
    maxTitleChars: z.number().int().min(20).max(100),
  }),
  clips: z.object({
    count: z.number().int().min(0).max(4).describe("Kolik klipů z dílu (2–4; 0 = žádné)"),
    minSec: z.number().min(3),
    maxSec: z.number().max(180),
    padBeforeSec: z.number().min(0),
    padAfterSec: z.number().min(0),
    kinds: z
      .array(z.enum(["humor", "twist", "vote"]))
      .min(1)
      .describe("Pořadí druhů klipů: humor = nejvtipnější repliky, twist = klíčový zvrat, vote = výzva k hlasování na konci dílu"),
    render: z.boolean().describe("Vyříznout klipy jako MP4 (FFmpeg); jinak jen časy, titulky a popisky"),
    vertical: z.object({
      enabled: z.boolean().describe("Navíc svislá verze 9:16 (Shorts, Reels, TikTok) s rozmazaným pozadím a titulkem"),
      width: z.number().int().min(64).refine((n) => n % 2 === 0, "Rozměr videa musí být sudý"),
      height: z.number().int().min(64).refine((n) => n % 2 === 0, "Rozměr videa musí být sudý"),
    }),
    captionMaxChars: z.number().int().min(60).max(2200).describe("Maximální délka popisku klipu (bez hashtagů)"),
    hashtags: z.array(z.string().regex(/^#\S+$/)).max(10),
  }),
  thumbnail: z.object({
    width: z.number().int().min(320),
    height: z.number().int().min(180),
  }),
  quality: z.object({
    minWidth: z.number().int(),
    minHeight: z.number().int(),
    maxDriftSec: z.number().min(0).describe("Max. rozdíl délky videa a zvukové osy"),
    minDurationRatio: z.number().min(0).max(1).describe("Díl kratší než tento podíl cílové délky = upozornění"),
  }),
  youtube: z.object({
    privacyStatus: z.enum(["private", "unlisted", "public"]).describe("Bez nastavení by YouTube dal public – proto vždy explicitně"),
    categoryId: z.string().regex(/^\d+$/).describe("1 = Film & Animation"),
    selfDeclaredMadeForKids: z.boolean(),
    containsSyntheticMedia: z.boolean().describe("Prohlášení o AI / pozměněném obsahu (status.containsSyntheticMedia)"),
    notifySubscribers: z.boolean(),
    uploadThumbnail: z.boolean(),
    uploadCaptions: z.boolean().describe("Titulky SRT – vyžaduje scope youtube.force-ssl"),
    chunkSizeMb: z.number().int().min(1).max(256),
    playlistId: z.string().nullable(),
  }),
});

export type PublishConfig = z.infer<typeof PublishConfigSchema>;

export function loadPublishConfig(file: string): PublishConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Nelze načíst konfiguraci publikace ${file}: ${(err as Error).message}`);
  }
  const parsed = PublishConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace publikace ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
