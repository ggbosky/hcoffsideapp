import { z } from "zod";

const Sec = z.number().min(0);

/**
 * Kontrola tempa a délky dílu (config/production.json › pacing).
 * Prahy jsou v sekundách odhadnuté nebo změřené stopáže, ne v počtu znaků.
 */
export const PacingConfigSchema = z.object({
  targetSec: z.number().positive().nullable().describe("Cílová délka dílu; null = world.series.targetEpisodeLengthSec (480 s)"),
  minSec: z.number().positive().nullable().optional().describe("Pevná minimální délka dílu (s); kratší díl = chyba bez ohledu na toleranci (480 = 8 minut)"),
  tolerance: z.number().min(0).max(1).describe("Odchylka od cíle, kterou ještě tolerujeme bez varování (0,15 = ±15 %)"),
  hardTolerance: z.number().min(0).max(5).describe("Odchylka, nad kterou je to chyba (0,5 = méně než 50 % nebo víc než 150 % cíle)"),
  charsPerSecond: z.number().positive().describe("Odhad rychlosti řeči pro díl bez audia (znaky za sekundu)"),
  maxLineSec: Sec.describe("Replika delší než tolik sekund = varování"),
  maxLineWords: z.number().int().min(1).describe("Replika s víc slovy = varování"),
  maxStaticSec: Sec.describe("Nejdelší úsek bez změny v obraze (střih, jiný mluvčí, nová scéna)"),
  maxShotSec: Sec.describe("Záběr delší než tolik sekund = tip na rozdělení"),
  maxSceneSec: Sec.describe("Scéna delší než tolik sekund = varování (chybí změna lokace / děje)"),
  minScenes: z.number().int().min(1).describe("Minimální počet scén plného dílu"),
  maxMonologueLines: z.number().int().min(1).describe("Kolik replik po sobě smí mít jedna postava"),
  minActionChars: z.number().int().min(0).describe("Popis akce kratší než tolik znaků = tip (obraz nemá co ukazovat)"),
  enforce: z.enum(["warn", "block"]).describe("block = díl s chybou tempa se nenamluví (krok audio selže)"),
  autoSplit: z.object({
    enabled: z.boolean().describe("Po vygenerování scénáře automaticky rozdělit dlouhé repliky a záběry"),
    maxLineSec: Sec.describe("Delší repliky se rozdělí na kratší (podle vět, čárek, slov)"),
    maxShotSec: Sec.describe("Delší záběry s dialogem se rozdělí na víc záběrů se změnou úhlu/výrazu"),
    maxLinesPerShot: z.number().int().min(1).describe("Nejvíc replik v jednom záběru"),
  }),
});

export type PacingConfig = z.infer<typeof PacingConfigSchema>;
