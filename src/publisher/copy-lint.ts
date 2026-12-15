/*
 * Kontrola textů určených divákovi (název, háček, popisek, výzva) na „strojové“ fráze.
 * Pravidla vychází z příručky „AI tells“ (marketingové skills): tlačit na jedinou věc, kterou text říká,
 * a vyhnout se vzorcům, podle kterých čtenář pozná, že text psal stroj.
 */

export interface CopyTell {
  rule: string;
  match: string;
}

// JavaScriptové \b nezná české znaky (ž, š, č…) – hranice slov proto řešíme přes \p{L}.
const B = "(?<!\\p{L})";
const E = "(?!\\p{L})";
const re = (src: string) => new RegExp(src.replaceAll("<B>", B).replaceAll("<E>", E), "iu");

const RULES: { rule: string; re: RegExp }[] = [
  { rule: "dlouhá pomlčka (—)", re: /—/u },
  { rule: "popření a „pravé“ vysvětlení (Nejde o X, ale o Y)", re: re("<B>(nejde o|není to|to není|nejedná se o)<E>[^.!?\\n]{0,70}[,.;]\\s*(ale|nýbrž|je to|jde o|jedná se o)<E>") },
  { rule: "výčet toho, co chybí (Žádné X, žádné Y, žádné Z)", re: re("<B>žádn[éáýí]<E>[^.!?\\n]{0,30}[,.]\\s*žádn[éáýí]<E>[^.!?\\n]{0,30}[,.]\\s*žádn[éáýí]<E>") },
  { rule: "otázka na souhlas místo výzvy k akci", re: re("<B>(souhlasíte|co si o tom myslíte|jste s tím za jedno)\\?") },
  { rule: "výzva „lajkni a sdílej“", re: re("<B>(nezapomeňte|nezapomeň)<E>[^.!?\\n]{0,30}<B>(lajk|like|sdíl|zvonek)") },
  { rule: "reklamní klišé", re: re("<B>(ponořte se|nenechte si ujít|revoluční|ultimátní|zažijte|odemkněte)<E>") },
  { rule: "stohované vykřičníky", re: /!{2,}/u },
];

export function findAiTells(text: string): CopyTell[] {
  const out: CopyTell[] = [];
  for (const { rule, re } of RULES) {
    const m = re.exec(text);
    if (m) out.push({ rule, match: m[0].slice(0, 60) });
  }
  return out;
}
