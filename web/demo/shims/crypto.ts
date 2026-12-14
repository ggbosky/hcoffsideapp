"use strict";
// `node:crypto` pro prohlížeč: randomUUID z Web Crypto a nekryptografický hash
// (studio ho používá jen jako klíč cache namluvených klipů).

export const randomUUID = () => globalThis.crypto.randomUUID();

export function createHash(_algorithm: string) {
  let text = "";
  return {
    update(data: string | Uint8Array) {
      text += typeof data === "string" ? data : Array.from(data, (b) => String.fromCharCode(b)).join("");
      return this;
    },
    digest(_encoding: "hex") {
      // 8 nezávislých FNV-1a průchodů → 64 hex znaků
      let out = "";
      for (let lane = 0; lane < 8; lane++) {
        let h = (0x811c9dc5 ^ Math.imul(lane + 1, 0x9e3779b1)) >>> 0;
        for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
        out += h.toString(16).padStart(8, "0");
      }
      return out;
    },
  };
}

export default { randomUUID, createHash };
