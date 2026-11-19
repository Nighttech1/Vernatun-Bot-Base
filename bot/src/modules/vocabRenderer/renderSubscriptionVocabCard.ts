import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";
import { BOT_ROOT_DIR } from "../shared/paths.js";
import { CLUB_LOGO_LAYOUT, loadClubLogoPng } from "../shared/clubLogo.js";
import { chooseWordmarkVariant, containAnnouncePoster, recolorClubWordmark } from "../preflightPoster/posterLogo.js";
import type { VocabWordEntry } from "./vocabWord.js";

export const SUBSCRIPTION_VOCAB_LAYOUT = Object.freeze({
  width: 1080,
  height: 1350,
  panelOpacity: 0.55,
  panelLeft: 60,
  panelTop: 283,
  panelWidth: 960,
  panelHeight: 784,
  maximumPanelHeight: 1007,
  preferredFontSize: 38,
  minimumFontSize: 30,
});

export type VocabFontBuffers = { armenian: Buffer; cyrillic: Buffer };
let fontsPromise: Promise<VocabFontBuffers> | undefined;

/** Font bytes ship with the code archive; neither Chromium nor the bot downloads fonts. */
export async function loadSubscriptionVocabFonts(): Promise<VocabFontBuffers> {
  fontsPromise ??= Promise.all([
    fs.readFile(path.join(BOT_ROOT_DIR, "resources", "fonts", "NotoSansArmenian.ttf")),
    fs.readFile(path.join(BOT_ROOT_DIR, "resources", "fonts", "GolosText.ttf")),
  ]).then(([armenian, cyrillic]) => {
    if (armenian.length < 1000 || cyrillic.length < 1000) throw new Error("invalid_vocab_fonts");
    return { armenian, cyrillic };
  }).catch((error) => { fontsPromise = undefined; throw error; });
  return fontsPromise;
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function validText(value: unknown, max: number): value is string {
  return typeof value === "string" && !!value.trim() && value.length <= max && !/[\u0000-\u001f\u007f\u2028\u2029]/u.test(value);
}

function validateContent(words: VocabWordEntry[], topicTitle: string): boolean {
  return validText(topicTitle, 160) && words.length === 8 && words.every((word) =>
    validText(word?.armenian_word, 160) && validText(word?.russian_translation, 160) &&
    validText(word?.transcription, 160) && /[А-Яа-яЁё]/u.test(word.transcription) &&
    /^[А-Яа-яЁё\u0300\u0301\u2019\u02bc' .,!?;:\u2014\u2013-]+$/u.test(word.transcription) &&
    /[\u0531-\u0587]/u.test(word.armenian_word) && /[\u0400-\u052f]/u.test(word.russian_translation));
}

/** All lettering is HTML. The generated background carries no learning text or logo. */
export function subscriptionVocabCardHtml(
  words: VocabWordEntry[], background: Buffer, logo: Buffer, topicTitle: string, fonts: VocabFontBuffers,
): string {
  const L = SUBSCRIPTION_VOCAB_LAYOUT;
  const rows = words.map((word, index) => `<div class="vocab-row" data-row="${index}"><span lang="hy" class="hy">${escapeHtml(word.armenian_word.trim())}</span> <span lang="ru" class="pronunciation">(${escapeHtml(word.transcription.trim())})</span><span class="separator" aria-hidden="true"> — </span><span lang="ru" class="ru">${escapeHtml(word.russian_translation.trim())}</span></div>`).join("\n");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'"><style>
@font-face{font-family:VocabArmenian;src:url(data:font/ttf;base64,${fonts.armenian.toString("base64")}) format('truetype');font-style:normal;font-weight:100 900;font-display:block}
@font-face{font-family:VocabCyrillic;src:url(data:font/ttf;base64,${fonts.cyrillic.toString("base64")}) format('truetype');font-style:normal;font-weight:100 900;font-display:block}
*{box-sizing:border-box}html,body{margin:0;width:${L.width}px;height:${L.height}px;overflow:hidden;background:#18191b;color:#fff;font-family:VocabCyrillic,VocabArmenian,sans-serif}
.background{position:absolute;inset:0;width:1080px;height:1350px;object-fit:contain}
.logo{position:absolute;top:${CLUB_LOGO_LAYOUT.marginTop}px;right:${CLUB_LOGO_LAYOUT.marginRight}px;width:${CLUB_LOGO_LAYOUT.maxWidth}px;height:auto}
.panel{position:absolute;left:${L.panelLeft}px;top:${L.panelTop}px;width:${L.panelWidth}px;min-height:${L.panelHeight}px;max-height:${L.maximumPanelHeight}px;padding:34px 40px;background:rgba(0,0,0,${L.panelOpacity});border:1px solid rgba(255,255,255,.16);border-radius:20px;display:flex;flex-direction:column;justify-content:center}
.kicker{font-size:18px;font-weight:500;line-height:24px;letter-spacing:2.5px;color:rgba(255,255,255,.72);margin:0 0 12px}
.topic{font-family:VocabCyrillic,VocabArmenian,sans-serif;font-size:44px;font-weight:600;line-height:1.25;white-space:normal;overflow-wrap:anywhere;margin:0 0 22px;flex:none}
.rows{display:flex;flex-direction:column;gap:12px;flex:none}
.vocab-row{font-size:${L.preferredFontSize}px;line-height:1.38;white-space:normal;overflow-wrap:anywhere;flex:none}
.hy{font-family:VocabArmenian,VocabCyrillic,sans-serif;font-weight:600}.ru{font-family:VocabCyrillic,VocabArmenian,sans-serif;font-weight:400}.pronunciation{font-family:VocabCyrillic,sans-serif;font-weight:400;color:rgba(255,255,255,.88)}.separator{font-family:VocabCyrillic,sans-serif;color:rgba(255,255,255,.55);font-weight:400}
</style></head><body><img class="background" alt="" src="data:image/png;base64,${background.toString("base64")}"><img class="logo" alt="Вернатун" src="data:image/png;base64,${logo.toString("base64")}"><main class="panel"><p class="kicker">СЛОВА И ФРАЗЫ</p><h1 class="topic">${escapeHtml(topicTitle)}</h1><div class="rows">${rows}</div></main></body></html>`;
}

/** One offline Chromium screenshot; overflow blocks delivery instead of clipping translations. */
export async function renderSubscriptionVocabCard(
  words: VocabWordEntry[], backgroundBuffer: Buffer, topicTitle: string,
): Promise<{ ok: true; png: Buffer; html: string } | { ok: false; error: string }> {
  if (!Array.isArray(words) || !validateContent(words, topicTitle)) {
    return { ok: false, error: "Для карточки нужны восемь армянских слов и фраз, произношение русскими буквами, перевод и точная тема анонса." };
  }
  if (!Buffer.isBuffer(backgroundBuffer) || backgroundBuffer.length < 1000 || backgroundBuffer.length > 20 * 1024 * 1024) {
    return { ok: false, error: "Генератор вернул некорректный фон карточки." };
  }
  let browser;
  try {
    const fonts = await loadSubscriptionVocabFonts();
    const originalLogo = await loadClubLogoPng();
    if (!originalLogo) return { ok: false, error: "Не найден оригинальный логотип клуба для карточки." };
    const contained = await containAnnouncePoster(backgroundBuffer);
    const variant = await chooseWordmarkVariant(contained.png, originalLogo);
    const logo = await recolorClubWordmark(originalLogo, variant);
    const sourceHtml = subscriptionVocabCardHtml(words, contained.png, logo.png, topicTitle, fonts);
    browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    await page.setContent(sourceHtml, { waitUntil: "load", timeout: 20_000 });
    await page.evaluate("document.fonts.ready");
    await page.waitForFunction("Array.from(document.images).every(image => image.complete && image.naturalWidth > 0)", undefined, { timeout: 10_000 });
    const fitted = await page.evaluate(`(() => {
      const rows = [...document.querySelectorAll('.vocab-row')];
      const title = document.querySelector('.topic');
      const panel = document.querySelector('.panel');
      const logo = document.querySelector('.logo');
      const fonts = [...document.fonts];
      if (!fonts.some(f => f.family === 'VocabArmenian' && f.status === 'loaded') || !fonts.some(f => f.family === 'VocabCyrillic' && f.status === 'loaded')) return false;
      const fits = () => {
        const box=panel.getBoundingClientRect(), logoBox=logo.getBoundingClientRect();
        if (box.top < logoBox.bottom+16 || box.left<0 || box.right>1080 || box.bottom>1290 || panel.scrollHeight>panel.clientHeight) return false;
        let previousBottom=title.getBoundingClientRect().bottom;
        return [title,...rows].every(element => {
          const b=element.getBoundingClientRect();
          const inside=b.left>=box.left+39&&b.right<=box.right-39&&b.top>=box.top+32&&b.bottom<=box.bottom-32&&element.scrollWidth<=element.clientWidth;
          if(element!==title && b.top<previousBottom+8)return false;
          previousBottom=b.bottom;
          return inside;
        });
      };
      for (let rowSize=${SUBSCRIPTION_VOCAB_LAYOUT.preferredFontSize};rowSize >= ${SUBSCRIPTION_VOCAB_LAYOUT.minimumFontSize};rowSize--) {
        rows.forEach(row => row.style.fontSize = rowSize+'px');
        title.style.fontSize=Math.max(34,rowSize+6)+'px';
        if(fits())return true;
      }
      return false;
    })()`);
    if (!fitted) return { ok: false, error: "Слова, произношение и тема не помещаются в карточку читаемым шрифтом даже с переносами. Создайте карточку заново с более короткими фразами." };
    const png = await page.screenshot({ type: "png", animations: "disabled" });
    const meta = await sharp(png).metadata();
    if (meta.width !== 1080 || meta.height !== 1350) throw new Error("unexpected_vocab_dimensions");
    return { ok: true, png, html: await page.content() };
  } catch {
    return { ok: false, error: "Не удалось собрать HTML-карточку. Проверьте Chromium, комплект шрифтов resources/fonts и логотип." };
  } finally {
    await browser?.close().catch(() => {});
  }
}

