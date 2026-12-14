"use strict";
// Ukázka na GitHub Pages běží bez Claude API (scénáře píše offline šablona).
const unavailable = () => new Error("Claude API není v ukázce na GitHub Pages dostupné – použij lokální aplikaci s ANTHROPIC_API_KEY.");

export default class Anthropic {
  constructor() {
    throw unavailable();
  }
}
export function betaZodOutputFormat(): never {
  throw unavailable();
}
