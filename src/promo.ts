import { readFileSync } from "node:fs";
import { z } from "zod";

/*
 * Promo e-shopu a sociálních sítí – config/promo.json (jiná cesta: PROMO_CONFIG).
 *
 * Kde se promo objeví:
 *   - vypravěč na konci dílu přidá jednu větu (`spoken`) → je ve Word scénáři k namluvení i v TTS,
 *   - poslední sekundy videa: karta „merch + sítě“ (stejný styl jako hlasovací karty),
 *   - popisky YouTube a ostatních platforem: odkaz na store a sítě.
 * Síť s prázdnou adresou se nikde neukazuje – stačí doplnit `url` (a případně `handle`).
 */

const SocialSchema = z.object({
  platform: z.string().min(1).describe("Název sítě, např. YouTube, TikTok, Instagram, Facebook"),
  short: z.string().min(1).max(3).describe("Zkratka do kolečka na kartě (YT, TT, IG, FB…)"),
  handle: z.string().default("").describe("Jméno účtu, např. @hcoffside"),
  url: z.string().default("").describe("Odkaz na profil (prázdné = síť se nezobrazí)"),
});

export const PromoConfigSchema = z.object({
  $schema: z.string().optional(),
  enabled: z.boolean().default(true),
  store: z.object({
    name: z.string().min(1).describe("Název obchodu"),
    url: z.string().describe("Odkaz na obchod"),
    pitch: z.string().describe("Krátké lákadlo na kartě, např. „Dresy, čepice a puky HC Offside“"),
    code: z.string().default("").describe("Slevový kód (volitelné)"),
  }),
  socials: z.array(SocialSchema).default([]),
  spoken: z.string().default("").describe("Věta vypravěče na konci dílu (namluvíš ji ze scénáře). Prázdné = bez věty."),
  endCardSec: z.number().min(0).max(20).default(6).describe("Jak dlouho je na konci dílu karta s obchodem a sítěmi (0 = vypnuto)"),
  heading: z.string().default("PODPOŘ HC OFFSIDE").describe("Nadpis karty"),
});
export type PromoConfig = z.infer<typeof PromoConfigSchema>;

export function loadPromoConfig(file: string): PromoConfig | null {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const parsed = PromoConfigSchema.safeParse(raw);
  if (!parsed.success) throw new Error(`Neplatná konfigurace promo ${file}:\n${z.prettifyError(parsed.error)}`);
  return parsed.data.enabled ? parsed.data : null;
}

/** Sítě, které mají vyplněnou adresu. */
export const activeSocials = (p: PromoConfig) => p.socials.filter((s) => s.url.trim());

const bare = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");

/** Řádky do popisku: long = YouTube/Facebook/web (plné odkazy), short = TikTok/Reels (stručně). */
export function promoLines(p: PromoConfig | null | undefined, style: "long" | "short"): string[] {
  if (!p) return [];
  const code = p.store.code ? ` (kód ${p.store.code})` : "";
  if (style === "short") return p.store.url ? [`🛒 Merch HC Offside: ${bare(p.store.url)}${code}`] : [];
  const lines: string[] = [];
  if (p.store.url) lines.push(`🛒 ${p.store.name.toUpperCase()} – ${p.store.pitch}${code}: ${p.store.url}`);
  for (const s of activeSocials(p)) lines.push(`${s.platform}: ${s.url}`);
  return lines;
}

/** Řádky karty na konci videa (první = obchod, pak sítě). */
export function promoCardRows(p: PromoConfig): { label: string; value?: string; tone?: "ok" | "accent" | "muted" }[] {
  const rows: { label: string; value?: string; tone?: "ok" | "accent" | "muted" }[] = [];
  if (p.store.url) rows.push({ label: `★  ${bare(p.store.url)}`, value: p.store.code ? `kód ${p.store.code}` : undefined, tone: "ok" });
  for (const s of activeSocials(p).slice(0, 3)) rows.push({ label: `${s.short}  ${s.handle || bare(s.url)}`, tone: "accent" });
  return rows;
}
