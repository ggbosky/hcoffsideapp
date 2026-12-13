import path from "node:path";

/** Výstupní adresář dílu: OUTPUT_DIR/episodes/<id>/ (audio, video, publikační balíček…). */
export const episodeOutputDir = (outputRoot: string, episodeId: string) => path.join(outputRoot, "episodes", episodeId);
