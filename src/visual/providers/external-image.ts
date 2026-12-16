import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Expression } from "../../domain";
import { describe, type BackgroundRequest, type CharacterRequest, type LocalAssetProvider, type ResolvedAsset, type VisualAssetProvider } from "../assets";
import { imageSize } from "../raster";

/** Služba, která umí vygenerovat obrázek z textu, případně upravit existující (konzistence postavy). */
export interface ImageClient {
  readonly name: string;
  generate(req: { prompt: string; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer>;
  edit(req: { prompt: string; image: Buffer; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer>;
}

export interface ExternalImageOptions {
  /** Společný styl do všech promptů. */
  style: string;
  /** Které výrazy postav generovat; ostatní se vezmou z neutral. */
  generateExpressions: Expression[];
  /** Max. počet nových obrázků za jeden běh (pojistka proti útratě). */
  maxImagesPerRun: number;
}

const EXPRESSION_PROMPT: Record<Expression, string> = {
  neutral: "neutrální výraz, uvolněný postoj",
  talking: "mluví – pootevřená ústa, lehká gestikulace rukou",
  surprised: "překvapený – vytřeštěné oči, zvednuté obočí, ruce mírně od těla",
  tired: "unavený – svěšená ramena, přivřené oči",
  happy: "radost – široký úsměv",
  angry: "naštvaný – zamračené obočí, sevřené rty",
  worried: "ustaraný – svraštělé čelo, nejistý postoj",
  sad: "smutný – sklopený pohled, pokleslé koutky",
};

/**
 * Generuje chybějící pozadí a postavy externí službou (např. OpenAI Images) a ukládá je
 * DO KNIHOVNY (assets/…), takže se příště použijí znovu a postavy zůstanou konzistentní.
 * Další výrazy postavy vznikají úpravou jejího neutrálního obrázku (stejný vzhled).
 * Při chybě nebo vyčerpaném limitu použije lokální knihovnu / zástupný obrázek.
 */
export class ExternalImageProvider implements VisualAssetProvider {
  readonly name: string;
  readonly warnings: string[];
  generated = 0;
  private readonly pending = new Map<string, Promise<ResolvedAsset>>();

  constructor(
    private readonly local: LocalAssetProvider,
    private readonly client: ImageClient,
    private readonly opts: ExternalImageOptions,
  ) {
    this.name = `external:${client.name}`;
    this.warnings = local.warnings;
  }

  background(req: BackgroundRequest): Promise<ResolvedAsset> {
    const key = `${req.locationId}@${req.timeOfDay ?? "-"}`;
    return this.once(`bg:${key}`, async () => {
      if (this.local.findBackground(req)) return this.local.background(req);
      const l = req.location;
      const prompt = [
        this.opts.style,
        "Pozadí scény animovaného seriálu, BEZ postav a BEZ textu, široký záběr 16:9, volné místo pro postavy uprostřed dole.",
        l ? `${l.name}. ${l.description}. Vizuální poznámky: ${l.visualNotes}.` : req.locationId,
        l?.visual.palette.length ? `Barevná paleta: ${l.visual.palette.join(", ")}.` : "",
        "Denní světlo, neutrální osvětlení (denní dobu dotónuje střižna).",
      ].join(" ");
      const file = this.local.resolvePath(`backgrounds/${req.locationId}.png`);
      return this.tryGenerate(key, "background", file, () => this.client.generate({ prompt, size: "landscape", transparent: false }), () => this.local.background(req));
    });
  }

  character(req: CharacterRequest): Promise<ResolvedAsset> {
    if (req.mouthClosed) return this.closedMouth(req);
    const target: Expression = this.opts.generateExpressions.includes(req.expression) ? req.expression : "neutral";
    return this.once(`ch:${req.characterId}:${req.expression}`, async () => {
      // V knihovně už je požadovaný (nebo cílový) výraz → lokální řešení.
      if (this.local.findCharacter({ ...req, expression: req.expression }, true) || this.local.findCharacter({ ...req, expression: target }, true)) {
        return this.local.character(req);
      }
      const key = `${req.characterId}:${target}`;
      const file = this.local.resolvePath(`characters/${req.characterId}/${target}.png`);
      const c = req.character;
      const look = c ? `${c.name}${c.nickname ? ` „${c.nickname}“` : ""}: ${c.visual.styleNotes}. Barvy: ${c.visual.palette.join(", ")}.` : req.characterId;
      const fallback = () => this.local.character(req);

      if (target === "neutral") {
        const prompt = [this.opts.style, "Celá postava zepředu, stojí, ruce podél těla, průhledné pozadí, bez textu a bez stínu na zemi.", look, EXPRESSION_PROMPT.neutral].join(" ");
        return this.tryGenerate(key, "character", file, () => this.client.generate({ prompt, size: "portrait", transparent: true }), fallback);
      }
      // Jiný výraz: úprava neutrálního obrázku → stejná postava.
      const neutral = await this.character({ ...req, expression: "neutral" });
      const prompt = `Stejná postava, stejné oblečení, proporce, barvy a kreslený styl. Změň jen výraz a pózu: ${EXPRESSION_PROMPT[target]}. Celá postava, průhledné pozadí, bez textu.`;
      if (neutral.source === "builtin" || neutral.source === "placeholder") {
        const full = [this.opts.style, "Celá postava zepředu, průhledné pozadí, bez textu.", look, EXPRESSION_PROMPT[target]].join(" ");
        return this.tryGenerate(key, "character", file, () => this.client.generate({ prompt: full, size: "portrait", transparent: true }), fallback);
      }
      return this.tryGenerate(key, "character", file, async () => this.client.edit({ prompt, image: await readFile(neutral.file), size: "portrait", transparent: true }), fallback);
    });
  }

  /** Lip-sync: `talking-closed` z knihovny, jinak úprava obrázku `talking` (stejná postava, zavřená pusa). */
  private closedMouth(req: CharacterRequest): Promise<ResolvedAsset> {
    return this.once(`ch:${req.characterId}:${req.expression}:closed`, async () => {
      const open = await this.character({ ...req, mouthClosed: false });
      if (req.expression !== "talking") return open;
      const lib = this.local.findCharacter(req, true);
      if (lib && lib.file.includes("talking-closed")) return this.local.character(req);
      // Vestavěná kresba má vlastní zavřenou pusu.
      if (open.source === "builtin" || open.source === "placeholder") return this.local.character(req);
      const file = this.local.resolvePath(`characters/${req.characterId}/talking-closed.png`);
      const prompt = "Úplně stejný obrázek, stejná postava, póza, oblečení, barvy, velikost i pozadí. Změň jen ústa: zavřená, rty u sebe (mezi dvěma slovy). Nic jiného neměň.";
      return this.tryGenerate(`${req.characterId}:talking-closed`, "character", file, async () => this.client.edit({ prompt, image: await readFile(open.file), size: "portrait", transparent: true }), async () => open);
    });
  }

  private async tryGenerate(
    key: string,
    kind: ResolvedAsset["kind"],
    file: string,
    run: () => Promise<Buffer>,
    fallback: () => Promise<ResolvedAsset>,
  ): Promise<ResolvedAsset> {
    if (this.generated >= this.opts.maxImagesPerRun) {
      this.warn(`Limit ${this.opts.maxImagesPerRun} nových obrázků za běh vyčerpán – „${key}“ dostal zástupný/náhradní obrázek.`);
      return fallback();
    }
    this.generated++;
    try {
      const png = await run();
      imageSize(png); // ověří, že přišel obrázek
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, png);
      return describe(kind, key, file, "generated", `vygenerováno (${this.client.name}), uloženo do knihovny`);
    } catch (err) {
      this.warn(`Generování „${key}“ selhalo: ${(err as Error).message}`);
      return fallback();
    }
  }

  private warn(message: string) {
    if (!this.warnings.includes(message)) this.warnings.push(message);
  }

  private once(key: string, fn: () => Promise<ResolvedAsset>): Promise<ResolvedAsset> {
    let p = this.pending.get(key);
    if (!p) {
      p = fn();
      this.pending.set(key, p);
    }
    return p;
  }
}

// ── OpenAI Images API ────────────────────────────────────────────────────────

type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface OpenAIImageOptions {
  apiKey: string;
  model: string;
  quality: "low" | "medium" | "high" | "auto";
  timeoutSec?: number;
  baseUrl?: string;
}

/**
 * OpenAI Images API (bez SDK):
 *   POST /v1/images/generations  (JSON)          → data[0].b64_json
 *   POST /v1/images/edits        (multipart, image[]) → data[0].b64_json
 * GPT image modely vracejí vždy base64; průhledné pozadí vyžaduje PNG/WebP.
 */
export class OpenAIImageClient implements ImageClient {
  readonly name = "openai";
  private readonly baseUrl: string;

  constructor(
    private readonly opts: OpenAIImageOptions,
    private readonly fetchImpl: FetchLike = fetch,
  ) {
    if (!opts.apiKey.trim()) throw new Error("Chybí OPENAI_API_KEY.");
    this.baseUrl = (opts.baseUrl ?? "https://api.openai.com").replace(/\/+$/, "");
  }

  async generate(req: { prompt: string; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer> {
    return this.call("/v1/images/generations", {
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: this.opts.model,
        prompt: req.prompt,
        size: req.size === "landscape" ? "1536x1024" : "1024x1536",
        quality: this.opts.quality,
        background: req.transparent ? "transparent" : "opaque",
        output_format: "png",
        n: 1,
      }),
    });
  }

  async edit(req: { prompt: string; image: Buffer; size: "landscape" | "portrait"; transparent: boolean }): Promise<Buffer> {
    const form = new FormData();
    form.append("model", this.opts.model);
    form.append("prompt", req.prompt);
    form.append("image[]", new Blob([new Uint8Array(req.image)], { type: "image/png" }), "reference.png");
    form.append("size", req.size === "landscape" ? "1536x1024" : "1024x1536");
    form.append("quality", this.opts.quality);
    form.append("background", req.transparent ? "transparent" : "opaque");
    form.append("output_format", "png");
    return this.call("/v1/images/edits", { body: form });
  }

  private async call(endpoint: string, init: { headers?: Record<string, string>; body: string | FormData }): Promise<Buffer> {
    const res = await this.fetchImpl(`${this.baseUrl}${endpoint}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.opts.apiKey}`, ...init.headers },
      body: init.body,
      signal: AbortSignal.timeout((this.opts.timeoutSec ?? 180) * 1000),
    });
    const text = await res.text();
    let json: { data?: { b64_json?: string }[]; error?: { message?: string } } = {};
    try {
      json = JSON.parse(text);
    } catch {
      // není JSON
    }
    if (!res.ok) {
      const detail = json.error?.message ?? text.slice(0, 300);
      if (res.status === 401) throw new Error(`OpenAI odmítl API klíč (401): ${detail}`);
      throw new Error(`OpenAI ${res.status}: ${detail}`);
    }
    const b64 = json.data?.[0]?.b64_json;
    if (!b64) throw new Error("OpenAI nevrátil obrázek (chybí data[0].b64_json).");
    return Buffer.from(b64, "base64");
  }
}
