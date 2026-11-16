import fs from "node:fs/promises";
import path from "node:path";
import { ASSETS_DIR } from "./paths.js";

/** Основной шрифт постера модуля 1 — Bodoni (assets/fonts/bodoni.ttf). */
export const ANNOUNCE_FONT_FILE = path.join(ASSETS_DIR, "fonts", "bodoni.ttf");
export const ANNOUNCE_FONT_FAMILY = "'AnnounceBodoni', 'Bodoni MT', 'Didot', serif";

let cachedFontDef = "";

/** SVG `<defs>` с @font-face (base64), если TTF лежит в assets/fonts. */
export async function loadAnnounceFontFaceSvgDef(): Promise<string> {
  if (cachedFontDef) return cachedFontDef;
  try {
    const buf = await fs.readFile(ANNOUNCE_FONT_FILE);
    if (buf.length < 1000) {
      console.warn("[announceFont] bodoni.ttf слишком мал или пуст — SVG без встроенного шрифта");
      return "";
    }
    const b64 = buf.toString("base64");
    cachedFontDef = `<defs><style type="text/css"><![CDATA[
@font-face{font-family:'AnnounceBodoni';src:url('data:font/truetype;charset=utf-8;base64,${b64}') format('truetype');font-weight:400;font-style:normal;}
]]></style></defs>`;
    return cachedFontDef;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[announceFont] Не удалось прочитать bodoni.ttf:", msg);
    return "";
  }
}
