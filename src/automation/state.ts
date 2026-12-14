import type { EpisodeScript, PipelineRun, PipelineStage, PipelineStep, VotingRound } from "../domain";
import { PIPELINE_STEPS } from "../domain";

/*
 * Odvození stavu běhu z faktů (čisté funkce – žádné I/O).
 * Fakta sbírá run-store.ts (díl, kolo, existence souborů, balíček); tady se jen rozhoduje.
 */

export interface EpisodeFacts {
  episodeNumber: number;
  round: VotingRound | null;
  episode: EpisodeScript | null;
  /** Audio dílu existuje i se soubory (manifest, celá stopa). */
  audioReady: boolean;
  /** Celé video existuje, soubor je na disku a vzniklo z aktuálního audia. */
  videoReady: boolean;
  /** Otisk uloženého balíčku (null = balíček není). */
  packageFingerprint: string | null;
  /** Kontrola kvality (krok 7) blokuje: video neprošlo → není „video hotové“; balíček neprošel → nečeká na schválení. */
  videoGateFailed?: boolean;
  packageGateFailed?: boolean;
  /** Otisk, který by měl balíček pro aktuální stav dílu. */
  currentFingerprint: string | null;
  run: PipelineRun | null;
  requireApproval: boolean;
  dryRun: boolean;
}

export const STEP_LABELS: Record<PipelineStep, string> = {
  close_voting: "Uzavření hlasování",
  script: "Scénář",
  audio: "Audio",
  video: "Video",
  package: "Publikační balíček",
  approval: "Schválení",
  publish: "Publikace",
};

export const STAGE_LABELS: Record<PipelineStage, string> = {
  draft: "Koncept – běží hlasování",
  voting_closed: "Hlasování uzavřeno",
  script_ready: "Scénář hotový",
  audio_ready: "Audio hotové",
  video_ready: "Video hotové",
  awaiting_approval: "Čeká na schválení",
  approved: "Schváleno – čeká na publikaci",
  published: "Zveřejněno",
  failed: "Selhalo",
};

/** Je krok hotový podle skutečného stavu? (Idempotence: hotový krok se znovu nespouští.) */
export function isStepDone(step: PipelineStep, f: EpisodeFacts): boolean {
  switch (step) {
    case "close_voting":
      return Boolean(f.episode) || f.round?.status === "closed";
    case "script":
      return Boolean(f.episode);
    case "audio":
      return f.audioReady;
    case "video":
      return f.videoReady;
    case "package":
      return f.packageFingerprint !== null && f.packageFingerprint === f.currentFingerprint && !f.packageGateFailed;
    case "approval":
      if (!isStepDone("package", f)) return false;
      // Živá publikace vyžaduje schválení vždy; v dry-run jen podle nastavení.
      if (!f.requireApproval && f.dryRun) return true;
      return approvalValid(f);
    case "publish":
      return publicationValid(f);
  }
}

export function approvalValid(f: EpisodeFacts): boolean {
  const a = f.run?.approval;
  return a?.status === "approved" && a.packageFingerprint === f.currentFingerprint;
}

export function rejectionValid(f: EpisodeFacts): boolean {
  const a = f.run?.approval;
  return a?.status === "rejected" && a.packageFingerprint === f.currentFingerprint;
}

/**
 * Publikace platí, když je živá (natrvalo – nové nahrání by vytvořilo duplicitní video),
 * nebo v dry-run režimu pro aktuální balíček.
 */
export function publicationValid(f: EpisodeFacts): boolean {
  const p = f.run?.publication;
  if (!p) return false;
  if (!p.dryRun) return true;
  return f.dryRun && p.packageFingerprint === f.currentFingerprint;
}

/** První krok, který ještě není hotový (null = vše hotovo). */
export function nextStep(f: EpisodeFacts): PipelineStep | null {
  return PIPELINE_STEPS.find((s) => !isStepDone(s, f)) ?? null;
}

/** Fáze běhu podle faktů. Chyba se ukazuje, dokud selhaný krok nedoběhne úspěšně. */
export function deriveStage(f: EpisodeFacts): PipelineStage {
  if (isStepDone("publish", f)) return "published";
  const failure = f.run?.failure;
  if (failure && !isStepDone(failure.step, f)) return "failed";
  if (isStepDone("approval", f)) return "approved";
  if (isStepDone("package", f)) return "awaiting_approval";
  if (f.videoReady) return "video_ready";
  if (f.audioReady) return "audio_ready";
  if (f.episode) return "script_ready";
  if (f.round?.status === "closed") return "voting_closed";
  return "draft";
}

/** Fáze, kterou běh měl před chybou (pro „selhalo po …“). */
export function stageWithoutFailure(f: EpisodeFacts): PipelineStage {
  return deriveStage({ ...f, run: f.run ? { ...f.run, failure: null } : null });
}

/** Lidsky čitelný další krok – pro CLI a dashboard. */
export function nextAction(f: EpisodeFacts): string {
  const stage = deriveStage(f);
  const id = f.episode?.id ?? `díl ${f.episodeNumber}`;
  switch (stage) {
    case "published":
      return f.run?.publication?.dryRun ? "Hotovo v dry-run režimu (nic nenahráno). Naostro: DRY_RUN=false + schválení." : "Zveřejněno.";
    case "failed": {
      const fl = f.run!.failure!;
      return `Opravit příčinu a zopakovat krok „${STEP_LABELS[fl.step]}“: npm run cli -- retry ${id}`;
    }
    case "draft":
      return "Čeká se na konec hlasování (nebo npm run cli -- close).";
    case "awaiting_approval":
      return rejectionValid(f)
        ? `Zamítnuto: ${f.run!.approval!.note ?? "bez poznámky"}. Oprav díl (např. přegeneruj video) a připrav balíček znovu.`
        : `Zkontroluj publish/review.md a schval: npm run cli -- approve ${id}`;
    case "approved":
      return `Publikovat: npm run cli -- publish ${id}${f.dryRun ? " (dry-run)" : ""}`;
    default: {
      const step = nextStep(f);
      return step ? `Další krok: ${STEP_LABELS[step]} (npm run run-pipeline -- ${id})` : "";
    }
  }
}
