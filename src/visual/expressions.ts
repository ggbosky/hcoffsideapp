import type { Expression } from "../domain";

/**
 * Emoce ze scénáře (volný český text, např. „nervózní humor“, „panika“) → výraz postavy,
 * pro který existuje obrázek. Pořadí pravidel = priorita.
 */
const RULES: [Expression, RegExp][] = [
  ["surprised", /(překvap|šok|údiv|ohrom|zaskoč|vyděš|nevěř)/i],
  ["tired", /(unaven|vyčerp|ospal|zmož|vyšťav|rezign|otráv)/i],
  ["angry", /(vztek|zlost|naštv|rozčil|povýšen|škodolib|výsměch|pohrd|vzdor)/i],
  ["worried", /(panik|nejist|nervóz|strach|obav|napět|úzkost|stres|zamyšl)/i],
  ["sad", /(smut|zklam|lítost|sklíčen|zdrcen)/i],
  ["happy", /(radost|nadšen|humor|úsměv|optimis|spokojen|hrd|šťast|veselý|vítěz|odhodl)/i],
];

export function expressionForEmotion(emotion: string | null | undefined): Expression {
  if (!emotion) return "neutral";
  for (const [expression, re] of RULES) if (re.test(emotion)) return expression;
  return "neutral";
}

/** Náhradní výrazy, když obrázek pro požadovaný výraz chybí (vždy končí na neutral). */
export function expressionFallbacks(expression: Expression): Expression[] {
  const chain: Partial<Record<Expression, Expression[]>> = {
    talking: ["talking", "happy", "neutral"],
    worried: ["worried", "surprised", "neutral"],
    sad: ["sad", "tired", "neutral"],
    angry: ["angry", "neutral"],
  };
  const list = chain[expression] ?? [expression];
  return list.includes("neutral") ? list : [...list, "neutral"];
}
