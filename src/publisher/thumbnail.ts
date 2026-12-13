import { esc, svgDoc } from "../visual/svg";
import { truncate } from "./timeline";

/** Zalomí text do řádků o max. `max` znacích. */
function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (!cur) cur = word;
    else if (`${cur} ${word}`.length <= max) cur += ` ${word}`;
    else {
      out.push(cur);
      cur = word;
    }
  }
  if (cur) out.push(cur);
  if (out.length > lines) return [...out.slice(0, lines - 1), truncate(out.slice(lines - 1).join(" "), max)];
  return out;
}

/**
 * Náhledový obrázek videa (YouTube thumbnail): snímek z dílu + ztmavení + velký název a štítek dílu.
 * `frame` = PNG snímek (data URI nebo null → jen barevné pozadí).
 */
export function thumbnailSvg(opts: { width: number; height: number; frame: string | null; series: string; episodeNumber: number; title: string; hook: string | null }): string {
  const W = 1280;
  const H = 720;
  const lines = wrap(opts.title.toUpperCase(), 18, 3);
  const size = lines.length >= 3 ? 74 : 88;
  const top = H - 70 - lines.length * size * 1.08;
  const bg = opts.frame
    ? `<image href="${opts.frame}" x="0" y="0" width="${W}" height="${H}" preserveAspectRatio="xMidYMid slice"/>`
    : `<rect width="${W}" height="${H}" fill="#12305a"/>`;
  const body = `
  <defs>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#000" stop-opacity="0.05"/>
      <stop offset="0.45" stop-color="#000" stop-opacity="0.15"/>
      <stop offset="1" stop-color="#000" stop-opacity="0.82"/>
    </linearGradient>
  </defs>
  ${bg}
  <rect width="${W}" height="${H}" fill="url(#shade)"/>
  <g transform="translate(48 44)">
    <rect width="${42 + opts.series.length * 19}" height="58" rx="12" fill="#0b1d36" fill-opacity="0.85"/>
    <text x="21" y="40" font-size="32" font-weight="bold" fill="#ffffff">${esc(opts.series)}</text>
  </g>
  <g transform="translate(${W - 48} 44)">
    <rect x="-190" width="190" height="58" rx="12" fill="#e63946"/>
    <text x="-95" y="41" font-size="34" font-weight="bold" fill="#fff" text-anchor="middle">DÍL ${opts.episodeNumber}</text>
  </g>
  ${opts.hook ? `<g transform="translate(48 ${top - 64})"><rect width="${Math.round(44 + opts.hook.length * 20.5)}" height="50" rx="10" fill="#ffd166"/><text x="20" y="35" font-size="29" font-weight="bold" fill="#1d1d1d">${esc(opts.hook.toUpperCase())}</text></g>` : ""}
  ${lines
    .map(
      (l, i) =>
        `<text x="48" y="${top + (i + 1) * size * 1.02}" font-size="${size}" font-weight="bold" fill="#ffffff" stroke="#000" stroke-width="8" stroke-linejoin="round" paint-order="stroke">${esc(l)}</text>`,
    )
    .join("\n  ")}`;
  return svgDoc(W, H, body, opts.width, opts.height);
}
