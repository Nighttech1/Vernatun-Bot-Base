import { chromium } from "playwright";
import sharp from "sharp";
import { CLUB_LOGO_LAYOUT, loadClubLogoPng } from "../shared/clubLogo.js";
import { chooseWordmarkVariant, containAnnouncePoster, recolorClubWordmark, type PosterLogoMetadata } from "./posterLogo.js";

import { brandFontCss } from "../shared/announceFont.js";
import type { AnnounceLlmJson } from "./types.js";

function escapeText(value: string) {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
type PosterText = Pick<AnnounceLlmJson, "title" | "subtitle" | "date" | "time" | "location">;

// left, top, width and height as percentages of the 4:5 canvas.
type Zone = [number, number, number, number];
type Layout = { heading: Zone; details: Zone; align: "left" | "center" | "right"; detailsAlign?: "left" | "center" | "right" };
const layouts: Record<string, Layout> = {
  "left-editorial": { heading: [8, 20, 46, 27], details: [8, 74, 64, 19], align: "left" },
  "bottom-cinema": { heading: [8, 61, 84, 19], details: [8, 81, 84, 13], align: "center" },
  "upper-left-open": { heading: [8, 10, 59, 24], details: [8, 38, 65, 18], align: "left" },
  "central-pause": { heading: [12, 28, 76, 25], details: [8, 74, 65, 19], align: "center", detailsAlign: "left" },
  "diagonal-story": { heading: [8, 20, 54, 27], details: [46, 73, 46, 20], align: "left", detailsAlign: "right" },
  "lower-left-observation": { heading: [8, 60, 59, 25], details: [8, 9, 59, 19], align: "left" },
};
function zoneStyle([left, top, width, height]: Zone, align: string) {
  return `left:${left}%;top:${top}%;width:${width}%;height:${height}%;text-align:${align}`;
}

export function aiAnnouncePhotoHtml(photoPng: Buffer, logoPng: Buffer, background = { r: 23, g: 23, b: 23 }, fields?: PosterText, fonts = "", layoutId?: string): string {
  const layout = layoutId && Object.prototype.hasOwnProperty.call(layouts, layoutId) ? layouts[layoutId] : layouts["bottom-cinema"];
  const copy = fields ? `<section style="${zoneStyle(layout.heading, layout.align)}"><div><h1>${escapeText(fields.title)}</h1><p>${escapeText(fields.subtitle)}</p></div></section><section style="${zoneStyle(layout.details, layout.detailsAlign ?? layout.align)}"><div><p>${[fields.date, fields.time].filter(Boolean).map(escapeText).join(" · ")}</p><p>${escapeText(fields.location).replace(/(д\.)\s+(?=\d)/giu, "$1&nbsp;")}</p></div></section>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>
${fonts}
section{position:absolute;display:flex;flex-direction:column;justify-content:center;color:white;text-shadow:0 2px 6px #141414,0 0 18px #141414;font:400 48px/1.12 Glanz,'Noto Sans Armenian',sans-serif;overflow-wrap:anywhere}
section>div{flex:none}h1{font:inherit;font-size:1.65em;margin:0}p{margin:0}p+p,h1+p{margin-top:.25em}p:empty{display:none}
html,body{margin:0;width:1080px;height:1350px;overflow:hidden;background:rgb(${background.r},${background.g},${background.b})}
.photo{position:absolute;inset:0;width:1080px;height:1350px;object-fit:contain}
.logo{position:absolute;top:${CLUB_LOGO_LAYOUT.marginTop}px;right:${CLUB_LOGO_LAYOUT.marginRight}px;width:${CLUB_LOGO_LAYOUT.maxWidth}px;height:auto;object-fit:contain}
</style></head><body><img class="photo" alt="" src="data:image/png;base64,${photoPng.toString("base64")}">${copy}<img class="logo" alt="" src="data:image/png;base64,${logoPng.toString("base64")}"></body></html>`;
}

export async function renderAiAnnouncePhoto(photo: Buffer, fields?: PosterText, layoutId?: string): Promise<
  { ok: true; png: Buffer; html: string; logo: PosterLogoMetadata } | { ok: false; error: string }
> {
  const logo = await loadClubLogoPng();
  if (!logo) return { ok: false, error: "Не найден оригинальный логотип клуба для HTML-слоя." };
  let browser;
  try {
    const contained = await containAnnouncePoster(photo);
    const variant = await chooseWordmarkVariant(contained.png, logo);
    const recolored = await recolorClubWordmark(logo, variant);
    const logoMeta = await sharp(logo).metadata();
    const scale = CLUB_LOGO_LAYOUT.maxWidth / logoMeta.width!;
    const bounds = { left: 1080 - CLUB_LOGO_LAYOUT.marginRight - CLUB_LOGO_LAYOUT.maxWidth,
      top: CLUB_LOGO_LAYOUT.marginTop, width: CLUB_LOGO_LAYOUT.maxWidth, height: Math.round(logoMeta.height! * scale) };
    const native = recolored.wordmarkNativeBounds;
    const wordmarkBounds = { left: bounds.left + Math.floor(native.left * scale), top: bounds.top + Math.floor(native.top * scale),
      width: Math.ceil((native.left + native.width) * scale) - Math.floor(native.left * scale),
      height: Math.ceil((native.top + native.height) * scale) - Math.floor(native.top * scale) };
    const html = aiAnnouncePhotoHtml(contained.png, recolored.png, contained.background, fields, fields ? await brandFontCss() : "", layoutId);
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction("Array.from(document.images).every(image => image.complete && image.naturalWidth > 0)", undefined, { timeout: 10_000 });
    if (fields) {
      const fits = await page.evaluate(`(async () => {
        await document.fonts.ready;
        for (const panel of document.querySelectorAll("section")) {
          const content = panel.firstElementChild;
          for (let size = 48; size >= 30; size -= 2) {
            panel.style.fontSize = size + "px";
            if (content.offsetHeight <= panel.clientHeight && content.scrollWidth <= panel.clientWidth) break;
            if (size === 30) return false;
          }
        }
        return true;
      })()`);
      if (!fits) return { ok: false, error: "Текст афиши не помещается. Сократите заголовок или описание." };
    }
    const png = await page.screenshot({ type: "png", animations: "disabled" });
    return { ok: true, png, html, logo: { variant, bounds, wordmarkTop: recolored.wordmarkTop, wordmarkBounds } };
  } catch {
    return { ok: false, error: "Не удалось собрать HTML-слой с логотипом. Проверьте установленный Chromium и PLAYWRIGHT_BROWSERS_PATH." };
  } finally {
    await browser?.close().catch(() => {});
  }
}
