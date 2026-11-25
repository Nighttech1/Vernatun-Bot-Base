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

export function aiAnnouncePhotoHtml(photoPng: Buffer, logoPng: Buffer, background = { r: 23, g: 23, b: 23 }, fields?: PosterText, fonts = ""): string {
  const copy = fields ? `<section><h1>${escapeText(fields.title)}</h1><p>${escapeText(fields.subtitle)}</p><p>${[fields.date, fields.time].filter(Boolean).map(escapeText).join(" · ")}</p><p>${escapeText(fields.location).replace(/(д\.)\s+(?=\d)/giu, "$1&nbsp;")}</p></section>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>
${fonts}
section{box-sizing:border-box;position:absolute;inset:auto 0 0;padding:100px 76px 84px;color:white;background:linear-gradient(transparent,rgba(10,10,12,.92) 75%);font:400 48px/1.12 Glanz,'Noto Sans Armenian',sans-serif;overflow-wrap:break-word}
h1{font:inherit;font-size:1.65em;margin:0}p{margin:.3em 0 0}p:empty{display:none}
html,body{margin:0;width:1080px;height:1350px;overflow:hidden;background:rgb(${background.r},${background.g},${background.b})}
.photo{position:absolute;inset:0;width:1080px;height:1350px;object-fit:contain}
.logo{position:absolute;top:${CLUB_LOGO_LAYOUT.marginTop}px;right:${CLUB_LOGO_LAYOUT.marginRight}px;width:${CLUB_LOGO_LAYOUT.maxWidth}px;height:auto;object-fit:contain}
</style></head><body><img class="photo" alt="" src="data:image/png;base64,${photoPng.toString("base64")}">${copy}<img class="logo" alt="" src="data:image/png;base64,${logoPng.toString("base64")}"></body></html>`;
}

export async function renderAiAnnouncePhoto(photo: Buffer, fields?: PosterText): Promise<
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
    const html = aiAnnouncePhotoHtml(contained.png, recolored.png, contained.background, fields, fields ? await brandFontCss() : "");
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction("Array.from(document.images).every(image => image.complete && image.naturalWidth > 0)", undefined, { timeout: 10_000 });
    if (fields) {
      const fits = await page.evaluate(`(async () => {
        await document.fonts.ready;
        const panel = document.querySelector("section");
        for (let size = 48; size >= 30; size -= 2) {
          panel.style.fontSize = size + "px";
          if (panel.offsetHeight <= 850) return true;
        }
        return false;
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
