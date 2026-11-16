import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { chromium } from "playwright";
import { BOT_ROOT_DIR } from "../src/modules/shared/paths.js";
import { loadClubLogoPng } from "../src/modules/shared/clubLogo.js";
import { recolorClubWordmark } from "../src/modules/preflightPoster/posterLogo.js";
import {
  loadSubscriptionVocabFonts, renderSubscriptionVocabCard, subscriptionVocabCardHtml, SUBSCRIPTION_VOCAB_LAYOUT,
} from "../src/modules/vocabRenderer/renderSubscriptionVocabCard.js";
import type { VocabWordEntry } from "../src/modules/vocabRenderer/vocabWord.js";

const words: VocabWordEntry[] = [
  { armenian_word: "տուն", russian_translation: "дом", transcription: "MUST_NOT_APPEAR" },
  { armenian_word: "ընտանիք", russian_translation: "семья", transcription: "" },
  { armenian_word: "հյուր", russian_translation: "гость", transcription: "" },
  { armenian_word: "հարմարավետ", russian_translation: "уютный", transcription: "" },
  { armenian_word: "Բարի գալուստ", russian_translation: "Добро пожаловать", transcription: "" },
  { armenian_word: "Զգա քեզ ինչպես տանը", russian_translation: "Чувствуй себя как дома", transcription: "" },
  { armenian_word: "Սուրճ կուզե՞ս", russian_translation: "Хочешь кофе?", transcription: "" },
  { armenian_word: "Արի նստենք", russian_translation: "Давай присядем", transcription: "" },
];

/** Parse Unicode cmap, checking real glyph coverage rather than accepting a loaded .notdef font. */
function hasGlyph(font: Buffer, code: number): boolean {
  const tableCount = font.readUInt16BE(4);
  let cmap = -1;
  for (let i = 0; i < tableCount; i++) {
    const offset = 12 + i * 16;
    if (font.toString("ascii", offset, offset + 4) === "cmap") cmap = font.readUInt32BE(offset + 8);
  }
  if (cmap < 0) return false;
  for (let i = 0; i < font.readUInt16BE(cmap + 2); i++) {
    const sub = cmap + font.readUInt32BE(cmap + 4 + i * 8 + 4);
    const format = font.readUInt16BE(sub);
    if (format === 12) {
      for (let g = 0; g < font.readUInt32BE(sub + 12); g++) {
        const o = sub + 16 + g * 12;
        if (code >= font.readUInt32BE(o) && code <= font.readUInt32BE(o + 4)) return font.readUInt32BE(o + 8) + code - font.readUInt32BE(o) !== 0;
      }
    }
    if (format !== 4 || code > 0xffff) continue;
    const count = font.readUInt16BE(sub + 6) / 2;
    const end = sub + 14, start = end + count * 2 + 2, delta = start + count * 2, ranges = delta + count * 2;
    for (let s = 0; s < count; s++) {
      if (code < font.readUInt16BE(start + s * 2) || code > font.readUInt16BE(end + s * 2)) continue;
      const d = font.readInt16BE(delta + s * 2), r = font.readUInt16BE(ranges + s * 2);
      if (!r) return ((code + d) & 0xffff) !== 0;
      const glyph = font.readUInt16BE(ranges + s * 2 + r + 2 * (code - font.readUInt16BE(start + s * 2)));
      return glyph !== 0 && ((glyph + d) & 0xffff) !== 0;
    }
  }
  return false;
}

const fonts = await loadSubscriptionVocabFonts();
for (const word of words) {
  for (const char of word.armenian_word) assert(hasGlyph(fonts.armenian, char.codePointAt(0)!), `Armenian font missing ${char}`);
  for (const char of word.russian_translation) assert(hasGlyph(fonts.cyrillic, char.codePointAt(0)!), `Cyrillic font missing ${char}`);
}

// A deliberately synthetic local background. This test never calls Codex, a paid API or Telegram.
const bg = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#786550"/><stop offset="1" stop-color="#203a34"/></linearGradient></defs><rect width="1080" height="1350" fill="url(#g)"/><rect x="62" y="92" width="350" height="1040" rx="174" fill="#b5a381" opacity=".36"/><rect x="688" y="760" width="480" height="500" rx="60" fill="#c08051" opacity=".4"/></svg>`)).png().toBuffer();
const rendered = await renderSubscriptionVocabCard(words, bg, "Дом и уют");
assert(rendered.ok, rendered.ok ? undefined : rendered.error);
const meta = await sharp(rendered.png).metadata();
assert.equal(meta.width, 1080); assert.equal(meta.height, 1350); assert.equal(meta.format, "png");
assert(!rendered.html.includes("MUST_NOT_APPEAR"));
assert(rendered.html.includes("rgba(0,0,0,0.55)"));

const logo = await loadClubLogoPng();
assert(logo);
const recolored = await recolorClubWordmark(logo, "white");
const before = await sharp(logo).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const after = await sharp(recolored.png).ensureAlpha().raw().toBuffer();
const emblemBytes = recolored.wordmarkTop * before.info.width * 4;
assert(before.data.subarray(0, emblemBytes).equals(after.subarray(0, emblemBytes)), "Colored emblem must remain byte-identical");

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
let evidence;
try {
  const context = await browser.newContext({ viewport: { width: 1080, height: 1350 }, deviceScaleFactor: 1, offline: true });
  let externalRequests = 0;
  await context.route("**/*", (route) => { externalRequests++; return route.abort(); });
  const page = await context.newPage();
  await page.setContent(rendered.html, { waitUntil: "load" });
  await page.evaluate("document.fonts.ready");
  evidence = await page.evaluate(`(() => {
    const box = element => { const r=element.getBoundingClientRect(); return {left:r.left,top:r.top,width:r.width,height:r.height,right:r.right,bottom:r.bottom}; };
    return { fonts:[...document.fonts].map(f=>({family:f.family,status:f.status})),
      panel:{...box(document.querySelector('.panel')),background:getComputedStyle(document.querySelector('.panel')).backgroundColor},
      logo:box(document.querySelector('.logo')),
      rows:[...document.querySelectorAll('.vocab-row')].map(row => {
        const r=document.createRange(); r.selectNodeContents(row);
        return {text:row.textContent,...box(row),textWidth:r.getBoundingClientRect().width,scrollWidth:row.scrollWidth,clientWidth:row.clientWidth,
          fontSize:parseFloat(getComputedStyle(row).fontSize),whiteSpace:getComputedStyle(row).whiteSpace,
          glyphTops:[...r.getClientRects()].map(rect=>rect.top)};
      })};
  })()`) as {
    fonts: { family: string; status: string }[];
    panel: { left: number; top: number; width: number; height: number; background: string };
    logo: { left: number; top: number; width: number; bottom: number };
    rows: { text: string; textWidth: number; clientWidth: number; scrollWidth: number; fontSize: number; whiteSpace: string; glyphTops: number[] }[];
  };
  assert.equal(externalRequests, 0, "No browser network requests");
  assert(evidence.fonts.some(f => f.family === "VocabArmenian" && f.status === "loaded"));
  assert(evidence.fonts.some(f => f.family === "VocabCyrillic" && f.status === "loaded"));
  assert.equal(evidence.rows.length, 8);
  assert.equal(evidence.logo.left, 840); assert.equal(evidence.logo.top, 36); assert.equal(evidence.logo.width, 200);
  assert(evidence.logo.bottom + 16 < evidence.panel.top);
  assert.equal(evidence.panel.background, "rgba(0, 0, 0, 0.55)");
  assert.equal(new Set(evidence.rows.map(row => row.fontSize)).size, 1, "All rows have a common legible size");
  for (const row of evidence.rows) {
    assert(row.textWidth <= row.clientWidth); assert(row.scrollWidth <= row.clientWidth);
    assert(row.fontSize >= SUBSCRIPTION_VOCAB_LAYOUT.minimumFontSize); assert.equal(row.whiteSpace, "nowrap");
    // Armenian and Cyrillic have different native ascenders, but every span stays on the same baseline.
    assert(Math.max(...row.glyphTops) - Math.min(...row.glyphTops) < 18, "No wrapped second line");
  }
} finally { await browser.close(); }

const invalid = await renderSubscriptionVocabCard(words.slice(0, 7), bg, "Дом");
assert(!invalid.ok);
const overflow = await renderSubscriptionVocabCard(words.map(w => ({ ...w, armenian_word: "ա".repeat(55), russian_translation: "ш".repeat(55) })), bg, "Дом");
assert(!overflow.ok && overflow.error.includes("не помещаются"), "Long rows must fail instead of clipping or wrapping");
const multiline = await renderSubscriptionVocabCard(words, bg, "Дом\nи уют"); assert(!multiline.ok);
const injection = subscriptionVocabCardHtml(words, bg, logo, '<script>alert("x")</script>', fonts);
assert(!injection.includes("<script>")); assert(injection.includes("&lt;script&gt;"));

const output = path.resolve(process.env.VERNATUN_VOCAB_TEST_OUTPUT || path.join(BOT_ROOT_DIR, "..", "memory", "waves", "W-2026-11-16-subscription-vocab", "fixtures"));
await fs.mkdir(output, { recursive: true });
await fs.writeFile(path.join(output, "vocab-card-fixture.png"), rendered.png);
await fs.writeFile(path.join(output, "vocab-card-fixture.html"), rendered.html);
await fs.writeFile(path.join(output, "vocab-card-layout.json"), JSON.stringify({ syntheticBackground: true, glyphCoverage: true, ...evidence }, null, 2));
console.log("PASS subscription vocabulary HTML renderer: real glyph coverage, eight single-line pairs, offline fonts, colored emblem, .55 panel, overflow rejection", { pngBytes: rendered.png.length, output });
