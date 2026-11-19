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
  { armenian_word: "տուն", russian_translation: "дом", transcription: "тун" },
  { armenian_word: "ընտանիք", russian_translation: "семья", transcription: "ынтаник" },
  { armenian_word: "հյուր", russian_translation: "гость", transcription: "хюр" },
  { armenian_word: "հարմարավետ", russian_translation: "уютный", transcription: "хармаравет" },
  { armenian_word: "Բարի գալուստ", russian_translation: "Добро пожаловать", transcription: "бари галуст" },
  { armenian_word: "Զգա քեզ ինչպես տանը", russian_translation: "Чувствуй себя как дома", transcription: "зга кез инчпес таны" },
  { armenian_word: "Ո՞ւր ենք գնում", russian_translation: "Куда мы идём?", transcription: "ур энк гнум" },
  { armenian_word: "Արի նստենք", russian_translation: "Давай присядем", transcription: "ари нстенк" },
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
  for (const char of word.transcription) assert(hasGlyph(fonts.cyrillic, char.codePointAt(0)!), `Pronunciation font missing ${char}`);
}

// A deliberately synthetic local background. This test never calls Codex, a paid API or Telegram.
const bg = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350"><defs><linearGradient id="g" x2="1" y2="1"><stop stop-color="#786550"/><stop offset="1" stop-color="#203a34"/></linearGradient></defs><rect width="1080" height="1350" fill="url(#g)"/><rect x="62" y="92" width="350" height="1040" rx="174" fill="#b5a381" opacity=".36"/><rect x="688" y="760" width="480" height="500" rx="60" fill="#c08051" opacity=".4"/></svg>`)).png().toBuffer();
const rendered = await renderSubscriptionVocabCard(words, bg, "Дом и уют");
assert(rendered.ok, rendered.ok ? undefined : rendered.error);
const meta = await sharp(rendered.png).metadata();
assert.equal(meta.width, 1080); assert.equal(meta.height, 1350); assert.equal(meta.format, "png");
assert(rendered.html.includes("(тун)"));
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
      panel:{...box(document.querySelector('.panel')),background:getComputedStyle(document.querySelector('.panel')).backgroundColor,scrollHeight:document.querySelector('.panel').scrollHeight,clientHeight:document.querySelector('.panel').clientHeight},
      title:{...box(document.querySelector('.topic')),text:document.querySelector('.topic').textContent},
      logo:box(document.querySelector('.logo')),
      rows:[...document.querySelectorAll('.vocab-row')].map(row => {
        const r=document.createRange(); r.selectNodeContents(row);
        return {text:row.textContent,...box(row),textWidth:r.getBoundingClientRect().width,scrollWidth:row.scrollWidth,clientWidth:row.clientWidth,
          pronunciation:row.querySelector('.pronunciation').textContent,
          fontSize:parseFloat(getComputedStyle(row).fontSize),lineHeight:parseFloat(getComputedStyle(row).lineHeight),whiteSpace:getComputedStyle(row).whiteSpace,
          glyphTops:[...r.getClientRects()].map(rect=>rect.top)};
      })};
  })()`) as {
    fonts: { family: string; status: string }[];
    panel: { left: number; top: number; right:number; bottom:number; width: number; height: number; background: string; scrollHeight:number;clientHeight:number };
    title:{text:string;bottom:number};
    logo: { left: number; top: number; width: number; bottom: number };
    rows: { text: string; pronunciation:string; top:number;bottom:number;height:number;left:number;right:number;textWidth: number; clientWidth: number; scrollWidth: number; fontSize: number;lineHeight:number; whiteSpace: string; glyphTops: number[] }[];
  };
  assert.equal(externalRequests, 0, "No browser network requests");
  assert(evidence.fonts.some(f => f.family === "VocabArmenian" && f.status === "loaded"));
  assert(evidence.fonts.some(f => f.family === "VocabCyrillic" && f.status === "loaded"));
  assert.equal(evidence.rows.length, 8);
  assert.equal(evidence.logo.left, 840); assert.equal(evidence.logo.top, 36); assert.equal(evidence.logo.width, 200);
  assert(evidence.logo.bottom + 16 < evidence.panel.top);
  assert.equal(evidence.panel.background, "rgba(0, 0, 0, 0.55)");
  assert.equal(evidence.title.text,"Дом и уют", "The authoritative title is rendered verbatim");
  assert(evidence.panel.bottom<=1290 && evidence.panel.scrollHeight<=evidence.panel.clientHeight);
  assert.equal(new Set(evidence.rows.map(row => row.fontSize)).size, 1, "All rows have a common legible size");
  let previousBottom=evidence.title.bottom;
  for (const [index,row] of evidence.rows.entries()) {
    assert(row.textWidth <= row.clientWidth); assert(row.scrollWidth <= row.clientWidth);
    assert(row.fontSize >= SUBSCRIPTION_VOCAB_LAYOUT.minimumFontSize); assert.equal(row.whiteSpace, "normal");
    assert.equal(row.pronunciation,`(${words[index]!.transcription})`);
    assert(row.text.indexOf(row.pronunciation)<row.text.indexOf("—"),"Pronunciation precedes the dash");
    assert(row.top>=previousBottom+8,"Every entry starts its own nonoverlapping block");
    assert(row.left>=evidence.panel.left+39 && row.right<=evidence.panel.right-39 && row.bottom<=evidence.panel.bottom-32);
    previousBottom=row.bottom;
  }
  assert(evidence.rows.some(row=>row.height>row.lineHeight*1.5),"A long phrase wraps within its own entry instead of shrinking onto one line");
} finally { await browser.close(); }

const invalid = await renderSubscriptionVocabCard(words.slice(0, 7), bg, "Дом");
assert(!invalid.ok);
const overflow = await renderSubscriptionVocabCard(words.map(w => ({ ...w, armenian_word: "ա".repeat(160),transcription:"ш".repeat(160), russian_translation: "ш".repeat(160) })), bg, "Дом");
assert(!overflow.ok && overflow.error.includes("не помещаются"), "Excessive total height must fail instead of clipping or illegible shrinking");
const multiline = await renderSubscriptionVocabCard(words, bg, "Дом\nи уют"); assert(!multiline.ok);
for(const bad of ["", "tun", "տուն", "тун\nновая строка", "<b>тун</b>","(тун)"]) {
  assert(!(await renderSubscriptionVocabCard(words.map((w,i)=>i===0?{...w,transcription:bad}:w),bg,"Дом")).ok,"Malformed pronunciation fails before browser rendering");
}
const longTitle="Дом и уют: как мы принимаем гостей и создаём пространство для близких, друзей и новых тёплых встреч";
const wrappedTitle=await renderSubscriptionVocabCard(words,bg,longTitle);
assert(wrappedTitle.ok,wrappedTitle.ok?undefined:wrappedTitle.error);
assert(wrappedTitle.html.includes(longTitle),"Long exact title is retained rather than rephrased or truncated");
const maximumTitle=("Дом, близкие и гости — ".repeat(8)).slice(0,160);
const maximumTitleCard=await renderSubscriptionVocabCard(words,bg,maximumTitle);
assert(maximumTitleCard.ok,maximumTitleCard.ok?undefined:maximumTitleCard.error);
assert(maximumTitleCard.html.includes(maximumTitle));
const injectionWords=words.map((w,i)=>i===0?{...w,transcription:'тун <img src=x onerror="alert(1)">'}:w);
const injection = subscriptionVocabCardHtml(injectionWords, bg, logo, '<script>alert("x")</script>', fonts);
assert(!injection.includes("<script>")); assert(injection.includes("&lt;script&gt;"));
assert(!injection.includes('<img src=x'));assert(injection.includes('&lt;img src=x'));

const output = path.resolve(process.env.VERNATUN_VOCAB_TEST_OUTPUT || path.join(BOT_ROOT_DIR, "..", "memory", "waves", "W-2026-11-16-subscription-vocab", "fixtures"));
await fs.mkdir(output, { recursive: true });
await fs.writeFile(path.join(output, "vocab-card-fixture.png"), rendered.png);
await fs.writeFile(path.join(output, "vocab-card-fixture.html"), rendered.html);
await fs.writeFile(path.join(output, "vocab-card-long-title.png"), wrappedTitle.png);
await fs.writeFile(path.join(output, "vocab-card-maximum-title.png"), maximumTitleCard.png);
await fs.writeFile(path.join(output, "vocab-card-layout.json"), JSON.stringify({ syntheticBackground: true, glyphCoverage: true, ...evidence }, null, 2));
console.log("PASS subscription vocabulary HTML renderer: real glyph coverage, eight separate wrapping blocks, Cyrillic pronunciation before dash, exact wrapped title, offline fonts, colored emblem, readable geometry and overflow rejection", { pngBytes: rendered.png.length, output });

