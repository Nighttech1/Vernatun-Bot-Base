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

// Preserve the IDs in the worker's composition history, including central-pause.
// The middle of the photograph always belongs to the scene.
type Align = "left" | "center" | "right";
const layouts: Record<string, { top?: boolean; align: Align }> = {
  "left-editorial": { align: "left" },
  "bottom-cinema": { align: "center" },
  "upper-left-open": { top: true, align: "left" },
  "central-pause": { align: "center" },
  "diagonal-story": { align: "right" },
  "lower-left-observation": { top: true, align: "right" },
};

export function aiAnnouncePhotoHtml(photoPng: Buffer, logoPng: Buffer, background = { r: 23, g: 23, b: 23 }, fields?: PosterText, fonts = "", layoutId?: string): string {
  const layout = layoutId && Object.prototype.hasOwnProperty.call(layouts, layoutId) ? layouts[layoutId] : layouts["bottom-cinema"];
  const dateTime = fields && [fields.date, fields.time].filter(Boolean).map(escapeText).join(" · ");
  const copy = fields ? `<main class="${layout.top ? "split" : "stack"}" style="text-align:${layout.align}">
    <header><h1>${escapeText(fields.title)}</h1><p>${escapeText(fields.subtitle)}</p></header>
    <footer><p>${dateTime}</p><p>${escapeText(fields.location).replace(/(д\.)\s+(?=\d)/giu, "$1&nbsp;")}</p></footer>
  </main>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>
${fonts}
main{position:absolute;inset:0;color:#fff;font:400 52px/1.1 Glanz,'Noto Sans Armenian',sans-serif;text-shadow:0 2px 9px #0008;text-wrap:balance}
header,footer{position:absolute;left:6%;right:6%}
header{font-size:142px;bottom:calc(5% + var(--facts, 215px))}
footer{bottom:5%}
h1,p{font:inherit;margin:0}
h1{line-height:1.02}
header p{margin-top:14px;font-size:52px}
footer p+p{margin-top:8px}
p:empty{display:none}
.split header{bottom:auto;top:5%;right:25%;text-align:left}
main:before,.split:after{content:"";position:absolute;inset:0;pointer-events:none}
main:before{background:linear-gradient(to top,rgba(9,7,6,.84),rgba(9,7,6,.57) var(--base,36%),transparent calc(var(--base,36%) + 17%))}
.split:after{background:linear-gradient(to bottom,rgba(9,7,6,.73),rgba(9,7,6,.56) var(--cap,24%),transparent calc(var(--cap,24%) + 14%));mask-image:linear-gradient(to right,#000 75%,transparent 78%);z-index:-1}
main{isolation:isolate}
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
    let html = aiAnnouncePhotoHtml(contained.png, recolored.png, contained.background, fields, fields ? await brandFontCss() : "", layoutId);
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction("Array.from(document.images).every(image => image.complete && image.naturalWidth > 0)", undefined, { timeout: 10_000 });
    if (fields) {
      const fits = await page.evaluate(`(async () => {
        await document.fonts.ready;
        const main = document.querySelector("main");
        const header = main.querySelector("header"), footer = main.querySelector("footer");
        const split = main.classList.contains("split");
        const height = main.clientHeight;
        const fit = (panel, initial, minimum, limit) => {
          for (let size = initial; size >= minimum; size -= 2) {
            panel.style.fontSize = size + "px";
            if (panel.scrollWidth <= panel.clientWidth && panel.offsetHeight <= limit) return true;
          }
          return false;
        };
        if (!fit(footer, 54, 40, height * .157)) return false;
        const facts = footer.offsetHeight ? footer.offsetHeight + 28 : 0;
        main.style.setProperty("--facts", facts + "px");
        const available = split ? height * .25 : height * .36 - facts;
        if (!fit(header, 142, 72, available)) return false;
        if (split) main.style.setProperty("--cap", header.getBoundingClientRect().bottom + "px");
        const first = split ? footer : header;
        main.style.setProperty("--base", (height - first.getBoundingClientRect().top) + "px");
        return true;
      })()`);
      if (fits) html = await page.content();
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
