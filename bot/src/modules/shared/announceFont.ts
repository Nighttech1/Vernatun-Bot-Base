import fs from "node:fs/promises";
import path from "node:path";
import { BOT_ROOT_DIR } from "./paths.js";

export const BRAND_FONT_DIR = path.join(BOT_ROOT_DIR, "resources", "fonts");
export const ANNOUNCE_FONT_FILE = path.join(BRAND_FONT_DIR, "Glanz.otf");
export const ANNOUNCE_FONT_FAMILY = "Glanz, Noto Sans Armenian, sans-serif";

let css: Promise<string> | undefined;
export function brandFontCss(): Promise<string> {
  css ??= Promise.all([
    ["Glanz", "Glanz.otf", "otf", "opentype"],
    ["Noto Sans Armenian", "NotoSansArmenian.ttf", "ttf", "truetype"],
  ].map(async ([family, file, mime, format]) => {
    const bytes = await fs.readFile(path.join(BRAND_FONT_DIR, file!));
    return `@font-face{font-family:'${family}';src:url(data:font/${mime};base64,${bytes.toString("base64")}) format('${format}');font-style:normal;font-weight:400}`;
  })).then(faces => faces.join("\n")).catch(error => { css = undefined; throw error; });
  return css;
}

export async function loadAnnounceFontFaceSvgDef(): Promise<string> {
  return `<defs><style type="text/css"><![CDATA[${await brandFontCss()}]]></style></defs>`;
}
