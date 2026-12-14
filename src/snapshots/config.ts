import { z } from "zod";

/** Zálohy stavu světa (config/operations.json › snapshots). */
export const SnapshotsConfigSchema = z.object({
  enabled: z.boolean().describe("Automatické zálohy před uzavřením kola, úpravou dílu, resetem a návratem zpět"),
  keep: z.number().int().min(1).describe("Kolik automatických záloh ponechat (ruční se nemažou)"),
  reopenGraceMinutes: z
    .number()
    .int()
    .min(0)
    .describe("Po návratu zpět: kolo, kterému mezitím vypršel čas, se prodlouží o tolik minut (jinak by ho plánovač hned znovu uzavřel)"),
});

export type SnapshotsConfig = z.infer<typeof SnapshotsConfigSchema>;
