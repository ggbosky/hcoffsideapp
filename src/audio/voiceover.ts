import type { Character, EpisodeScript, WorldState } from "../domain";
import type { AudioConfig } from "./config";
import { speechUnits, type SpeechUnit } from "./studio";
import { padTimelineToMinimum } from "./timeline";
import { createZip } from "./zip";

/** Kolik znaků za sekundu přečte člověk běžným tempem (cca 150 slov za minutu). */
export const READING_CHARS_PER_SEC = 14;
/** Doporučené pauzy při nahrávání – podle nich aplikace nahrávku rozstříhá. */
export const PAUSE_BETWEEN_LINES_SEC = 1.5;
export const PAUSE_BETWEEN_SCENES_SEC = 3.5;

export interface VoiceoverEstimate {
  units: number;
  chars: number;
  /** Čistá řeč. */
  speechSec: number;
  /** Řeč + doporučené pauzy – to, co dá nahrávka při doporučeném postupu. */
  recordingSec: number;
  /** Délka hotového dílu po sestavení aplikací (se základními pauzami). */
  builtSec: number;
  /** Délka hotového dílu po případném prodloužení pauz do minima. */
  finalSec: number;
  /** Kolik minima chybí, ani když jsou pauzy nejdelší povolené. */
  shortBySec: number;
}

const ESTIMATE_RATE = 24000;

export function estimateVoiceover(units: SpeechUnit[], episode: Pick<EpisodeScript, "scenes">, timeline: AudioConfig["timeline"], minSec: number): VoiceoverEstimate {
  const chars = units.reduce((n, u) => n + u.text.length, 0);
  const speechSec = chars / READING_CHARS_PER_SEC;
  let pauses = 0;
  units.forEach((u, i) => {
    const next = units[i + 1];
    if (!next) return;
    pauses += u.sceneNumber !== next.sceneNumber ? PAUSE_BETWEEN_SCENES_SEC : PAUSE_BETWEEN_LINES_SEC;
  });
  // Stejný výpočet osy, jaký použije aplikace po nahrání (délky klipů odhadnuté z počtu znaků).
  const frames = (u: SpeechUnit) => Math.round((u.text.length / READING_CHARS_PER_SEC) * ESTIMATE_RATE);
  const intro = units.find((u) => u.kind === "intro");
  const outro = units.find((u) => u.kind === "outro");
  const padded = padTimelineToMinimum({
    episode,
    sampleRate: ESTIMATE_RATE,
    lineFrames: new Map(units.filter((u) => u.kind === "line").map((u) => [u.key, frames(u)])),
    introFrames: intro ? frames(intro) : null,
    outroFrames: outro ? frames(outro) : null,
    base: timeline,
    minSec,
  });
  return { units: units.length, chars, speechSec, recordingSec: speechSec + pauses, builtSec: padded.baseSec, finalSec: padded.totalSec, shortBySec: padded.shortBySec };
}

// ── Word (.docx) ─────────────────────────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

interface RunOpts {
  bold?: boolean;
  italic?: boolean;
  size?: number; // půlbody
  color?: string;
}
interface ParaOpts {
  style?: "Title" | "Heading1" | "Heading2";
  before?: number; // twips
  after?: number;
  shade?: string;
  keepNext?: boolean;
  indent?: number;
  border?: string;
}

const run = (text: string, o: RunOpts = {}) =>
  `<w:r><w:rPr>${o.bold ? "<w:b/>" : ""}${o.italic ? "<w:i/>" : ""}${o.color ? `<w:color w:val="${o.color}"/>` : ""}${o.size ? `<w:sz w:val="${o.size}"/><w:szCs w:val="${o.size}"/>` : ""}</w:rPr><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;

const para = (runs: string, o: ParaOpts = {}) =>
  `<w:p><w:pPr>${o.style ? `<w:pStyle w:val="${o.style}"/>` : ""}${o.keepNext ? "<w:keepNext/>" : ""}${o.border ? `<w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="${o.border}"/></w:pBdr>` : ""}${o.shade ? `<w:shd w:val="clear" w:color="auto" w:fill="${o.shade}"/>` : ""}<w:spacing w:before="${o.before ?? 0}" w:after="${o.after ?? 120}"/>${o.indent ? `<w:ind w:left="${o.indent}"/>` : ""}</w:pPr>${runs}</w:p>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:lang w:val="cs-CZ"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>
<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:spacing w:after="80"/></w:pPr><w:rPr><w:b/><w:color w:val="0B2545"/><w:sz w:val="52"/><w:szCs w:val="52"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="480" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:color w:val="13315C"/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>
<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:color w:val="13315C"/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>
</w:styles>`;

const SPEAKER_COLORS = ["B3261E", "1E6BB8", "2E7D32", "8E44AD", "C77700", "00838F", "6D4C41", "AD1457"];

export interface VoiceoverDocInput {
  episode: EpisodeScript;
  characters: Character[];
  world: WorldState;
  config: Pick<AudioConfig, "narration" | "tts" | "timeline"> & Partial<AudioConfig>;
  /** Cílová délka (s), kterou má hotový díl dát – výchozí 8 minut. */
  minSeconds?: number;
}

export function buildVoiceoverDocx(input: VoiceoverDocInput): Buffer {
  const { episode, world } = input;
  const units = speechUnits({
    episode,
    characters: input.characters,
    world,
    config: input.config as AudioConfig,
  });
  const est = estimateVoiceover(units, episode, input.config.timeline, input.minSeconds ?? 480);
  const minSec = input.minSeconds ?? 480;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
  const locationName = (id: string) => world.locations.find((l) => l.id === id)?.name ?? id;

  const colorOf = new Map<string, string>();
  const colorFor = (u: SpeechUnit) => {
    if (u.kind !== "line") return "555555";
    if (!colorOf.has(u.speakerId)) colorOf.set(u.speakerId, SPEAKER_COLORS[colorOf.size % SPEAKER_COLORS.length]!);
    return colorOf.get(u.speakerId)!;
  };

  const body: string[] = [];
  body.push(
    para(
      run(`${world.series.title} – díl ${episode.episodeNumber}`, {
        color: "5B6B7F",
        size: 24,
      }),
      { after: 0 },
    ),
  );
  body.push(para(run(episode.title), { style: "Title" }));
  body.push(
    para(run(episode.logline, { italic: true, color: "444444" }), {
      after: 200,
    }),
  );

  body.push(para(run("Scénář k namluvení", { bold: true, size: 26, color: "0B2545" }), { shade: "E8F0FA", after: 60, before: 120 }));
  body.push(
    para(
      run(
        `${est.units} vět (včetně úvodu a závěru vypravěče) · ${est.chars.toLocaleString("cs-CZ")} znaků · čistá řeč ≈ ${mmss(est.speechSec)} při tempu ${READING_CHARS_PER_SEC} znaků za sekundu`,
        { size: 24 },
      ),
      {
        shade: "E8F0FA",
        after: 60,
      },
    ),
  );
  if (minSec > 0) {
    const slower = Math.max(5, Math.ceil((est.shortBySec / Math.max(1, est.speechSec)) * 100));
    const verdict =
      est.shortBySec > 0
        ? run(
            `Pozor: i s nejdelšími pauzami by díl vyšel jen na ≈ ${mmss(est.finalSec)}, minimum je ${mmss(minSec)}. Čti pomaleji a výrazněji (asi o ${slower} %), nebo si v aplikaci nech scénář prodloužit.`,
            { size: 24, color: "B3261E", bold: true },
          )
        : est.finalSec > est.builtSec + 0.5
          ? run(`Hotový díl vyjde na ≈ ${mmss(est.builtSec)}; aplikace proto o něco prodlouží pauzy mezi větami, aby měl díl aspoň ${mmss(minSec)}. Čti klidně a nespěchej.`, {
              size: 24,
              color: "2E7D32",
              bold: true,
            })
          : run(`Hotový díl vyjde na ≈ ${mmss(est.finalSec)} – splňuje minimum ${mmss(minSec)}.`, { size: 24, color: "2E7D32", bold: true });
    body.push(para(verdict, { shade: "E8F0FA", after: 240 }));
  } else {
    body.push(para(run(`Hotový díl vyjde na ≈ ${mmss(est.finalSec)}.`, { size: 24 }), { shade: "E8F0FA", after: 240 }));
  }

  body.push(para(run("Jak nahrávat", { bold: true }), { style: "Heading2" }));
  const how = [
    "Nahraj celý díl jako jednu nahrávku (MP3, WAV nebo M4A) – třeba v telefonu, nebo zdarma v Audacity. Čti postupně shora dolů.",
    `Mezi replikami udělej pauzu asi ${PAUSE_BETWEEN_LINES_SEC.toString().replace(".", ",")} sekundy (v duchu napočítej „jedna–dva“), mezi scénami delší, asi ${PAUSE_BETWEEN_SCENES_SEC.toString().replace(".", ",")} sekundy. Podle těchto pauz aplikace nahrávku sama rozstřihne.`,
    "Čti jen černý text. Jméno postavy a údaje v závorce (emoce, pokyn) jsou jen nápověda – nahlas se nečtou.",
    "Postavy mírně odliš hlasem – nízký, vysoký, rychlejší, ztišený. Vypravěč čte klidně a čitelně.",
    "Přeřekl ses? Nejlíp chybu v nahrávce vystřihnout (Audacity), nebo nahrát celé znovu. Opakování věty by zmátlo rozstřihání.",
    "Hotový soubor nahraj v aplikaci: karta Díly → tvůj díl → záložka Zvuk → „Namluvím sám“. Aplikace nahrávku rozdělí na repliky, doplní hudbu a efekty a sladí s obrazem.",
  ];
  how.forEach((t, i) => body.push(para(run(`${i + 1}.  `, { bold: true, color: "13315C" }) + run(t, { size: 24 }), { indent: 360, after: 80 })));

  if (episode.hook) body.push(para(run("Háček (úvod): ", { bold: true, size: 24 }) + run(episode.hook, { italic: true, size: 24 }), { before: 160 }));

  // Obsazení
  const cast = [...new Map(units.filter((u) => u.kind === "line").map((u) => [u.speakerId, u.speakerName])).entries()];
  cast.forEach(([id], i) => colorOf.set(id, SPEAKER_COLORS[i % SPEAKER_COLORS.length]!));
  if (cast.length) {
    body.push(para(run("Role v tomto díle", { bold: true }), { style: "Heading2" }));
    for (const [id, name] of cast) {
      const ch = input.characters.find((c) => c.id === id);
      const note = ch?.voice.deliveryNotes || ch?.voice.description || "";
      const count = units.filter((u) => u.speakerId === id).length;
      body.push(
        para(
          run(name, { bold: true, color: colorOf.get(id)!, size: 24 }) +
            run(` – ${count}×${note ? ` · ${note}` : ""}`, {
              size: 22,
              color: "555555",
            }),
          { after: 40, indent: 360 },
        ),
      );
    }
  }

  // Samotný text
  body.push(para(run("Text k namluvení", { bold: true }), { style: "Heading1" }));
  let n = 0;
  let lastScene: number | null | undefined;
  for (const u of units) {
    if (u.kind === "intro") {
      body.push(
        para(run("ÚVOD – vypravěč", { bold: true, color: "13315C" }), {
          style: "Heading2",
        }),
      );
    } else if (u.kind === "outro") {
      body.push(pauseMarker(`pauza ${PAUSE_BETWEEN_SCENES_SEC.toString().replace(".", ",")} s`));
      body.push(
        para(
          run("ZÁVĚR – vypravěč (výzva k hlasování)", {
            bold: true,
            color: "13315C",
          }),
          { style: "Heading2" },
        ),
      );
    } else if (u.sceneNumber !== lastScene) {
      const scene = episode.scenes.find((s) => s.sceneNumber === u.sceneNumber);
      body.push(pauseMarker(`pauza ${PAUSE_BETWEEN_SCENES_SEC.toString().replace(".", ",")} s`));
      body.push(
        para(
          run(`SCÉNA ${u.sceneNumber} · ${scene ? locationName(scene.locationId) : ""}${scene ? ` · ${TIME_OF_DAY[scene.timeOfDay] ?? scene.timeOfDay}` : ""}`, {
            bold: true,
            color: "13315C",
          }),
          { style: "Heading2" },
        ),
      );
      if (scene?.summary) body.push(para(run(scene.summary, { italic: true, color: "666666", size: 22 }), { after: 120 }));
    } else {
      body.push(pauseMarker(`pauza ${PAUSE_BETWEEN_LINES_SEC.toString().replace(".", ",")} s`, true));
    }
    lastScene = u.sceneNumber;
    n++;
    const color = colorFor(u);
    const who = u.speakerName.toUpperCase();
    const hint = [u.kind === "line" ? u.emotion : "", u.delivery].filter(Boolean).join(" · ");
    body.push(
      para(
        run(`${n}.  `, { color: "999999", size: 22 }) + run(who, { bold: true, color, size: 24 }) + (hint ? run(`   (${hint})`, { italic: true, color: "7A7A7A", size: 21 }) : ""),
        {
          keepNext: true,
          after: 30,
          border: color,
          indent: 200,
        },
      ),
    );
    body.push(
      para(run(u.text, { size: 30 }), {
        after: 100,
        indent: 200,
        border: color,
      }),
    );
  }
  body.push(para(run("— konec —", { color: "999999", italic: true }), { before: 360 }));

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join("")}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  return createZip([
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    },
    {
      name: "word/_rels/document.xml.rels",
      data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: "word/styles.xml", data: STYLES },
    { name: "word/document.xml", data: documentXml },
  ]);
}

const TIME_OF_DAY: Record<string, string> = { morning: "ráno", day: "den", evening: "večer", night: "noc" };

function pauseMarker(label: string, small = false): string {
  return para(
    run(`— ${label} —`, {
      color: small ? "B0B0B0" : "8A8A8A",
      size: small ? 18 : 20,
      italic: true,
    }),
    { before: small ? 0 : 160, after: small ? 40 : 80, indent: 200 },
  );
}

export function voiceoverFileName(episode: Pick<EpisodeScript, "episodeNumber" | "title">): string {
  const slug = episode.title
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return `dil-${String(episode.episodeNumber).padStart(2, "0")}-${slug || "scenar"}-k-namluveni.docx`;
}
