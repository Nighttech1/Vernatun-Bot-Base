import { readFile } from "node:fs/promises";
import path from "node:path";
import { ANNOUNCE_FONT_FILE, BRAND_FONT_DIR } from "../shared/announceFont.js";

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
const layouts: Record<string, { align: Align; facts?: Align }> = {
  "left-editorial": { align: "left" },
  "bottom-cinema": { align: "center" },
  "upper-left-open": { align: "left", facts: "right" },
  "central-pause": { align: "center", facts: "left" },
  "diagonal-story": { align: "right" },
  "lower-left-observation": { align: "right", facts: "left" },
};

function photoTag(photo: Buffer) {
  return `<img class="photo" alt="" src="data:image/png;base64,${photo.toString("base64")}">`;
}

export function aiAnnouncePhotoHtml(photoPng: Buffer | null, logoPng: Buffer, background = { r: 23, g: 23, b: 23 }, fields?: PosterText, fonts = "", layoutId?: string): string {
  const layout = layoutId && Object.prototype.hasOwnProperty.call(layouts, layoutId) ? layouts[layoutId] : layouts["bottom-cinema"];
  const dateTime = fields && [fields.date, fields.time].filter(Boolean).map(escapeText).join(" · ");
  const copy = fields ? `<main style="text-align:${layout.align};--detail-align:${layout.facts ?? layout.align}">
    <header><h1>${escapeText(fields.title)}</h1><p>${escapeText(fields.subtitle)}</p></header>
    <footer><p>${dateTime}</p><p>${escapeText(fields.location).replace(/(д\.)\s+(?=\d)/giu, "$1&nbsp;")}</p></footer>
  </main>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>
${fonts}
main{position:absolute;inset:0;color:#fff;font:400 52px/1.1 Glanz,'Noto Sans Armenian',sans-serif;text-shadow:0 2px 9px #0008;text-wrap:balance}
header,footer{position:absolute;left:6%;right:6%}
header{font-size:142px;bottom:calc(5% + var(--facts, 215px))}
footer{bottom:5%;text-align:var(--detail-align)}
h1,p{font:inherit;margin:0}
h1{line-height:1.02}
header p{margin-top:14px;font-size:52px}
footer p+p{margin-top:8px}
p:empty{display:none}
main:before{content:"";position:absolute;inset:0;pointer-events:none}
main:before{background:linear-gradient(to top,rgba(9,7,6,.84),rgba(9,7,6,.57) var(--base,36%),transparent calc(var(--base,36%) + 17%))}
html,body{margin:0;width:1080px;height:1350px;overflow:hidden;background:${photoPng ? `rgb(${background.r},${background.g},${background.b})` : "/*poster-background*/transparent"}}
.photo{position:absolute;inset:0;width:1080px;height:1350px;object-fit:contain}
.logo{position:absolute;top:${CLUB_LOGO_LAYOUT.marginTop}px;right:${CLUB_LOGO_LAYOUT.marginRight}px;width:${CLUB_LOGO_LAYOUT.maxWidth}px;height:auto;object-fit:contain}
</style></head><body>${photoPng ? photoTag(photoPng) : "<!--poster-photo-->"}${copy}<img class="logo" alt="" src="data:image/png;base64,${logoPng.toString("base64")}"></body></html>`;
}

// Under sustained disk stalls starting an entire browser can take minutes.
// Check only Linux pressure metrics, never infer load from the amount of free RAM.
async function preferNativeOverlay(): Promise<boolean> {
  if (process.env.VERNATUN_POSTER_NATIVE === "1") return true;
  if (process.env.VERNATUN_POSTER_NATIVE === "0") return false;
  if (process.platform !== "linux") return false;
  try {
    const memory = await readFile("/proc/meminfo", "utf8");
    const available = Number(/^MemAvailable:\s+(\d+)/m.exec(memory)?.[1]);
    if (available < 1280 * 1024) return true;
    const pressure = await readFile("/proc/pressure/io", "utf8");
    return Number(/^full avg10=([\d.]+)/m.exec(pressure)?.[1]) >= 10;
  } catch { return false; }
}

async function nativeOverlay(logo: Buffer, fields?: PosterText, layoutId?: string): Promise<Buffer | null> {
  const mark = await sharp(logo).resize(CLUB_LOGO_LAYOUT.maxWidth).png().toBuffer();
  const layers: sharp.OverlayOptions[] = [];
  if (fields) {
    const layout = layoutId && Object.hasOwn(layouts, layoutId) ? layouts[layoutId] : layouts["bottom-cinema"];
    const heading = fields.title.trim(), subtitle = fields.subtitle.trim();
    const when = [fields.date, fields.time].filter(Boolean).join(" · ");
    const where = fields.location.replace(/((?:д|стр|корп)\.)\s+(?=\d)/giu, "$1\u00a0")
      .replace(/(\d)\s+(?=(?:стр|корп)\.)/giu, "$1\u00a0");
    const armenian = /[\u0530-\u058F]/u.test([heading, subtitle, where, when].join(""));
    if (armenian) {
      // Register the Armenian fallback in the same Pango font map as Glanz.
      await sharp({ text: { text: "Ա", font: "Noto Sans Armenian 24",
        fontfile: path.join(BRAND_FONT_DIR, "NotoSansArmenian.ttf") } }).metadata();
    }
    const block = async (value: string, size: number, align: Align) => {
      if (!value.trim()) return { width: 0, height: 0, image: null, align };
      const image = sharp({ text: {
        text: `<span foreground="#ffffff">${escapeText(value)}</span>`,
        font: `Glanz, Noto Sans Armenian ${size}`, fontfile: ANNOUNCE_FONT_FILE,
        width: 950, wrap: "word", align: align === "center" ? "centre" : align, rgba: true,
      } });
      const { width, height } = await image.metadata();
      return { width: width!, height: height!, image, align };
    };
    const fit = async (first: string, second: string, align: Align, facts: boolean, limit: number) => {
      const gap = !first || !second ? 0 : facts ? 8 : 14;
      for (let size = facts ? 54 : 142; size >= (facts ? 40 : 72); size -= 2) {
        const a = await block(first, size, align);
        if (a.width > 950 || a.height > limit) continue;
        const b = await block(second, facts ? size : 52, align);
        const height = a.height + gap + b.height;
        if (height <= limit && b.width <= 950) return { a, b, gap, height };
      }
      return null;
    };
    const footer = await fit(when, where, layout.facts ?? layout.align, true, 212);
    if (!footer) return null;
    const facts = footer.height ? footer.height + 28 : 0;
    const header = await fit(heading, subtitle, layout.align, false, 486 - facts);
    if (!header) return null;
    const top = 1350 - 68 - facts - header.height;
    const shade = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350">
      <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="${(top - 230) / 1350}" stop-color="#090706" stop-opacity="0"/>
      <stop offset="${top / 1350}" stop-color="#090706" stop-opacity=".57"/>
      <stop offset="1" stop-color="#090706" stop-opacity=".84"/></linearGradient></defs>
      <rect width="1080" height="1350" fill="url(#g)"/></svg>`);
    layers.push({ input: shade, top: 0, left: 0 });
    const draw = async (panel: NonNullable<typeof header>, y: number) => {
      for (const line of [panel.a, panel.b]) {
        if (line.image) {
          const left = line.align === "left" ? 65 : line.align === "right" ? 1015 - line.width : Math.round((1080 - line.width) / 2);
          layers.push({ input: await line.image.png().toBuffer(), left, top: y });
        }
        y += line.height + panel.gap;
      }
    };
    await draw(header, top);
    await draw(footer, 1350 - 68 - footer.height);
  }
  layers.push({ input: mark, left: 1080 - CLUB_LOGO_LAYOUT.marginRight - CLUB_LOGO_LAYOUT.maxWidth, top: CLUB_LOGO_LAYOUT.marginTop });
  return sharp({ create: { width: 1080, height: 1350, channels: 4, background: "#00000000" } })
    .composite(layers).png().toBuffer();
}

const renderErrors = {
  photo: "Не удалось обработать фотографию для афиши. Попробуйте создать её заново.",
  logo: "Не удалось подготовить логотип клуба. Проверьте файл логотипа и прозрачность фона.",
  fonts: "Не удалось загрузить шрифты афиши. Проверьте файлы Glanz и Noto Sans Armenian.",
  browser: "Не удалось запустить браузер для сборки афиши. Проверьте установку Chromium на сервере.",
  layout: "Не удалось сверстать текст и логотип афиши. Попробуйте ещё раз.",
  screenshot: "Не удалось сохранить слой с текстом и логотипом. Попробуйте ещё раз.",
  composite: "Не удалось соединить фотографию с текстом афиши. Попробуйте ещё раз.",
};

export async function renderAiAnnouncePhoto(photo: Buffer, fields?: PosterText, layoutId?: string): Promise<
  { ok: true; png: Buffer; html: string; logo: PosterLogoMetadata } | { ok: false; error: string }
> {
  return renderAttempt(photo, fields, layoutId, true);
}

async function renderAttempt(photo: Buffer, fields: PosterText | undefined, layoutId: string | undefined,
  canRetry: boolean): ReturnType<typeof renderAiAnnouncePhoto> {
  const logo = await loadClubLogoPng();
  if (!logo) return { ok: false, error: "Не найден оригинальный логотип клуба для HTML-слоя." };
  let stage: keyof typeof renderErrors = "photo";
  let browser;
  try {
    const contained = await containAnnouncePoster(photo);
    stage = "logo";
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
    const metadata = { variant, bounds, wordmarkTop: recolored.wordmarkTop, wordmarkBounds };
    if (!canRetry || await preferNativeOverlay()) {
      stage = "layout";
      console.log("[preflightPoster] native overlay", canRetry ? "resource budget" : "browser fallback");
      const overlay = await nativeOverlay(recolored.png, fields, layoutId);
      if (!overlay) return { ok: false, error: "Текст афиши не помещается. Сократите заголовок или описание." };
      stage = "composite";
      const png = await sharp(contained.png).flatten({ background: contained.background })
        .composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer();
      const html = `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}</style></head><body>${photoTag(png)}</body></html>`;
      return { ok: true, png, html, logo: metadata };
    }
    stage = "fonts";
    const fonts = fields ? await brandFontCss() : "";
    // Keep the multi-megabyte photograph out of the browser's HTML and protocol.
    // Chromium only needs to lay out the text, shading and logo at native size.
    let html = aiAnnouncePhotoHtml(null, recolored.png, contained.background, fields, fonts, layoutId);
    stage = "browser";
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    stage = "layout";
    await page.setContent(html, { waitUntil: "load", timeout: 20_000 });
    await page.waitForFunction("Array.from(document.images).every(image => image.complete && image.naturalWidth > 0)", undefined, { timeout: 10_000 });
    if (fields) {
      const fits = await page.evaluate(`(async () => {
        await document.fonts.ready;
        const main = document.querySelector("main");
        const header = main.querySelector("header"), footer = main.querySelector("footer");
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
        const available = height * .36 - facts;
        if (!fit(header, 142, 72, available)) return false;
        main.style.setProperty("--base", (height - header.getBoundingClientRect().top) + "px");
        return true;
      })()`);
      if (fits) html = await page.content();
      if (!fits) return { ok: false, error: "Текст афиши не помещается. Сократите заголовок или описание." };
    }
    stage = "screenshot";
    const overlay = await page.screenshot({ type: "png", animations: "disabled", omitBackground: true });
    stage = "composite";
    const { r, g, b } = contained.background;
    const png = await sharp(contained.png).flatten({ background: contained.background })
      .composite([{ input: overlay, left: 0, top: 0 }]).png().toBuffer();
    // Preserve the standalone, fully fitted HTML proof for callers.
    html = html.replace("/*poster-background*/transparent", `rgb(${r},${g},${b})`)
      .replace("<!--poster-photo-->", () => photoTag(contained.png));
    return { ok: true, png, html, logo: metadata };
  } catch (error) {
    const kind = error instanceof Error ? error.name : "Error";
    const code = (error as NodeJS.ErrnoException | null)?.code;
    console.error("[preflightPoster] render failed", { stage, kind, code });
    const transient = kind === "TimeoutError" || kind === "TargetClosedError";
    if (!canRetry || !(stage === "browser" || (transient && ["layout", "screenshot"].includes(stage)))) {
      return { ok: false, error: renderErrors[stage] };
    }
  } finally {
    await browser?.close().catch(() => {});
  }
  // Retry only the local render, without starting a second browser or AI job.
  return renderAttempt(photo, fields, layoutId, false);
}
