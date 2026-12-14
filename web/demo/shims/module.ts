"use strict";
// `node:module` – createRequire v prohlížeči nic nenajde (ffmpeg-static, písma DejaVu…).
export function createRequire(_url: string) {
  const req = (id: string): never => {
    throw Object.assign(new Error(`Cannot find module '${id}' (v prohlížeči není k dispozici)`), { code: "MODULE_NOT_FOUND" });
  };
  req.resolve = req;
  return req;
}
export default { createRequire };
