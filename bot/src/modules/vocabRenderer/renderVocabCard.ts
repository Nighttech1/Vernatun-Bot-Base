import sharp from "sharp";
import {
  ANNOUNCE_FONT_FAMILY,
  loadAnnounceFontFaceSvgDef,
} from "../shared/announceFont.js";
import {
  PROMO_LAYOUT,
  loadPromoLogoIcon,
} from "../preflightPoster/renderAnnouncePoster.js";
import { splitVocabWordsForTwoCards, type VocabWordEntry } from "./vocabWord.js";

/** Все координаты и кегли — правьте здесь (±10–20 px). */
export const VOCAB_LAYOUT = {
  width: 1080,
  height: 1350,
  panelAreaRatio: 0.8,
  panelCornerRadius: 16,
  panelPaddingX: 48,
  panelPaddingY: 32,

  /** Было mod1×2; уменьшено в 1.5× → mod1×4/3 (~320 px при mod1=240). */
  logoIconMaxWidth: Math.round((PROMO_LAYOUT.logoIconMaxWidth * 2) / 1.5),
  /** Опустить логотип на ~1 высоту заглавной буквы названия клуба. */
  logoBlockTopY: 20 + PROMO_LAYOUT.clubNameSize,

  clubNameSize: PROMO_LAYOUT.clubNameSize,
  clubNameLineGap: PROMO_LAYOUT.clubNameLineGap,
  /** Между низом круга и названием — 1 пустая строка (высота заглавной буквы). */
  clubNameGapAfterIcon: PROMO_LAYOUT.clubNameSize,

  /** Между низом названия клуба и блоком слов — 2 пустые строки. */
  wordsGapAfterHeader: PROMO_LAYOUT.clubNameSize * 2,

  armenianFontSize: 46,
  transcriptionFontSize: 32,
  translationFontSize: 36,
  lineSpacing: 10,
  /** Пустая строка между блоками слов. */
  blockGap: 40,

  minScale: 0.72,
  minArmenianFontSize: 30,
} as const;

type DrawLine = {
  text: string;
  y: number;
  fontSize: number;
  fontWeight: number;
  color: string;
};

function panelDimensions(): { x: number; y: number; w: number; h: number } {
  const k = Math.sqrt(VOCAB_LAYOUT.panelAreaRatio);
  const w = VOCAB_LAYOUT.width * k;
  const h = VOCAB_LAYOUT.height * k;
  return {
    x: (VOCAB_LAYOUT.width - w) / 2,
    y: (VOCAB_LAYOUT.height - h) / 2,
    w,
    h,
  };
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Перенос длинных строк по словам (аналог textwrap). */
export function wrapTextLines(text: string, maxChars: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const words = trimmed.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= maxChars) {
      line = next;
      continue;
    }
    if (line) lines.push(line);
    if (word.length > maxChars) {
      let rest = word;
      while (rest.length > maxChars) {
        lines.push(rest.slice(0, maxChars));
        rest = rest.slice(maxChars);
      }
      line = rest;
    } else {
      line = word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function maxCharsForWidth(maxWidthPx: number, fontSize: number): number {
  return Math.max(6, Math.floor(maxWidthPx / (fontSize * 0.55)));
}

function lineAdvance(fontSize: number): number {
  return fontSize + VOCAB_LAYOUT.lineSpacing;
}

/** Подпись Telegram — компактная одна строка. */
export function formatWordLine(w: VocabWordEntry): string {
  const arm = w.armenian_word.trim();
  const trans = w.transcription.trim();
  const rus = w.russian_translation.trim();
  let line = arm;
  if (trans) line += ` [${trans}]`;
  if (rus) line += ` - ${rus}`;
  return line;
}

function buildVocabClubNameSvg(iconBottomY: number, fontFamily: string, fontDef: string): string {
  const L = VOCAB_LAYOUT;
  const cx = L.width / 2;
  const startY = iconBottomY + L.clubNameGapAfterIcon + L.clubNameSize;
  const lh = L.clubNameSize + L.clubNameLineGap;
  const nameBlocks = PROMO_LAYOUT.clubNameLines.map((ln, i) => {
    const y = startY + i * lh;
    return `<text x="${cx}" y="${y}" text-anchor="middle" font-family="${fontFamily}" font-size="${L.clubNameSize}" font-weight="400" fill="${PROMO_LAYOUT.textColor}">${escapeXml(ln)}</text>`;
  }).join("\n  ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  ${fontDef}
  ${nameBlocks}
</svg>`;
}

function svgTextAscenderPx(fontSize: number): number {
  return Math.round(fontSize * 0.82);
}

function firstWordBaselineY(textBlockTopY: number, armFontSize: number): number {
  return textBlockTopY + svgTextAscenderPx(armFontSize);
}

function clubNameVisualBottomY(iconBottomY: number): number {
  const L = VOCAB_LAYOUT;
  const clubLines = PROMO_LAYOUT.clubNameLines.length;
  const startY = iconBottomY + L.clubNameGapAfterIcon + L.clubNameSize;
  const lh = L.clubNameSize + L.clubNameLineGap;
  const lastBaseline = startY + Math.max(0, clubLines - 1) * lh;
  return lastBaseline + Math.round(L.clubNameSize * 0.22);
}

function buildWordDrawPlan(
  words: VocabWordEntry[],
  scale: number,
  textBlockTopY: number,
  maxWidthPx: number,
): DrawLine[] {
  const L = VOCAB_LAYOUT;
  const cx = L.width / 2;
  const out: DrawLine[] = [];

  const armSize = Math.round(L.armenianFontSize * scale);
  const transSize = Math.round(L.transcriptionFontSize * scale);
  const rusSize = Math.round(L.translationFontSize * scale);
  const blockGap = Math.round(L.blockGap * scale);

  let currentY = firstWordBaselineY(textBlockTopY, armSize);

  const armWrap = maxCharsForWidth(maxWidthPx, armSize);
  const transWrap = maxCharsForWidth(maxWidthPx, transSize);
  const rusWrap = maxCharsForWidth(maxWidthPx, rusSize);

  void cx;
  for (let wi = 0; wi < words.length; wi++) {
    const w = words[wi]!;

    for (const ln of wrapTextLines(w.armenian_word, armWrap)) {
      out.push({
        text: ln,
        y: currentY,
        fontSize: armSize,
        fontWeight: 600,
        color: PROMO_LAYOUT.textColor,
      });
      currentY += lineAdvance(armSize);
    }

    const trans = w.transcription.trim();
    if (trans) {
      for (const ln of wrapTextLines(trans, transWrap)) {
        out.push({
          text: ln,
          y: currentY,
          fontSize: transSize,
          fontWeight: 400,
          color: "#a8a8a8",
        });
        currentY += lineAdvance(transSize);
      }
    }

    const rus = w.russian_translation.trim();
    if (rus) {
      for (const ln of wrapTextLines(rus, rusWrap)) {
        out.push({
          text: ln,
          y: currentY,
          fontSize: rusSize,
          fontWeight: 400,
          color: "#d4b49c",
        });
        currentY += lineAdvance(rusSize);
      }
    }

    if (wi < words.length - 1) currentY += blockGap;
  }

  return out;
}

function planBottomY(lines: DrawLine[]): number {
  if (!lines.length) return 0;
  const last = lines[lines.length - 1]!;
  return last.y + last.fontSize;
}

function resolveScale(words: VocabWordEntry[], textBlockTopY: number, maxWidthPx: number): number {
  const L = VOCAB_LAYOUT;
  const panel = panelDimensions();
  const maxY = panel.y + panel.h - L.panelPaddingY;
  let scale = 1;
  while (scale >= L.minScale) {
    const plan = buildWordDrawPlan(words, scale, textBlockTopY, maxWidthPx);
    if (planBottomY(plan) <= maxY) return scale;
    scale = Math.round((scale - 0.04) * 100) / 100;
  }
  return L.minScale;
}

function buildCenterPanelOverlaySvg(): string {
  const L = VOCAB_LAYOUT;
  const panel = panelDimensions();
  const overlayOpacity = (PROMO_LAYOUT.overlayAlpha / 255).toFixed(3);
  const r = L.panelCornerRadius;
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  <rect x="${panel.x}" y="${panel.y}" width="${panel.w}" height="${panel.h}" rx="${r}" ry="${r}" fill="rgba(0,0,0,${overlayOpacity})"/>
</svg>`;
}

function buildWordsOverlaySvg(
  words: VocabWordEntry[],
  fontDef: string,
  textBlockTopY: number,
  maxWidthPx: number,
  scale: number,
): string {
  const L = VOCAB_LAYOUT;
  const panel = panelDimensions();
  const cx = L.width / 2;
  const clipX = panel.x + L.panelPaddingX;
  const clipW = panel.w - L.panelPaddingX * 2;
  const clipY = Math.max(panel.y + 4, textBlockTopY - 4);
  const clipH = panel.y + panel.h - L.panelPaddingY - clipY;

  const lines = buildWordDrawPlan(words, scale, textBlockTopY, maxWidthPx);
  const nodes = lines
    .map(
      (ln) =>
        `  <text x="${cx}" y="${ln.y}" text-anchor="middle" font-family="${ANNOUNCE_FONT_FAMILY}" font-size="${ln.fontSize}" font-weight="${ln.fontWeight}" fill="${ln.color}" clip-path="url(#vocabWordsClip)">${escapeXml(ln.text)}</text>`,
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  ${fontDef}
  <defs>
    <clipPath id="vocabWordsClip">
      <rect x="${clipX}" y="${clipY}" width="${clipW}" height="${Math.max(0, clipH)}"/>
    </clipPath>
  </defs>
${nodes}
</svg>`;
}

type HeaderOverlay = {
  logo: sharp.OverlayOptions | null;
  clubNameSvg: Buffer | null;
  headerBottomY: number;
};

async function buildHeaderOverlay(fontDef: string): Promise<HeaderOverlay> {
  const L = VOCAB_LAYOUT;
  const logoRaw = await loadPromoLogoIcon();
  if (!logoRaw) {
    return { logo: null, clubNameSvg: null, headerBottomY: L.logoBlockTopY };
  }

  try {
    const logo = await sharp(logoRaw)
      .resize(L.logoIconMaxWidth, undefined, { fit: "inside" })
      .png()
      .toBuffer();
    const meta = await sharp(logo).metadata();
    const lw = meta.width ?? L.logoIconMaxWidth;
    const lh = meta.height ?? Math.round(L.logoIconMaxWidth * 0.85);
    const left = Math.round((L.width - lw) / 2);
    const top = L.logoBlockTopY;
    const iconBottomY = top + lh;

    const clubSvg = buildVocabClubNameSvg(iconBottomY, ANNOUNCE_FONT_FAMILY, fontDef);
    const headerBottomY = clubNameVisualBottomY(iconBottomY);

    return {
      logo: { input: logo, left, top, blend: "over" as const },
      clubNameSvg: Buffer.from(clubSvg, "utf-8"),
      headerBottomY,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[vocabRenderer] buildHeaderOverlay:", msg);
    return { logo: null, clubNameSvg: null, headerBottomY: L.logoBlockTopY };
  }
}

async function resizeBackgroundBuffer(bg: Buffer): Promise<Buffer> {
  /** cover → ровно 4:5; flatten убирает альфу (иначе Telegram может подложить белый фон). */
  return sharp(bg)
    .rotate()
    .resize(VOCAB_LAYOUT.width, VOCAB_LAYOUT.height, { fit: "cover", position: "centre" })
    .flatten({ background: { r: 20, g: 24, b: 28 } })
    .png()
    .toBuffer();
}

export async function renderVocabCard(
  words: VocabWordEntry[],
  backgroundBuffer: Buffer,
): Promise<{ ok: true; jpeg: Buffer } | { ok: false; error: string }> {
  if (words.length === 0) {
    return { ok: false, error: "Нет слов для карточки." };
  }
  if (backgroundBuffer.length < 100) {
    return { ok: false, error: "Фоновое изображение пустое или повреждено." };
  }
  try {
    const fontDef = await loadAnnounceFontFaceSvgDef();
    const header = await buildHeaderOverlay(fontDef);
    const panel = panelDimensions();
    const textBlockTopY = Math.max(
      panel.y + VOCAB_LAYOUT.panelPaddingY,
      header.headerBottomY + VOCAB_LAYOUT.wordsGapAfterHeader,
    );
    const maxWidthPx = panel.w - VOCAB_LAYOUT.panelPaddingX * 2;
    const scale = resolveScale(words, textBlockTopY, maxWidthPx);

    const base = sharp(await resizeBackgroundBuffer(backgroundBuffer));
    const panelSvg = buildCenterPanelOverlaySvg();
    const wordsSvg = buildWordsOverlaySvg(words, fontDef, textBlockTopY, maxWidthPx, scale);

    /** Фон → плашка → слова → логотип и название клуба (сверху всего, вне плашки). */
    const layers: sharp.OverlayOptions[] = [
      { input: Buffer.from(panelSvg, "utf-8"), blend: "over" },
      { input: Buffer.from(wordsSvg, "utf-8"), blend: "over" },
    ];
    if (header.logo) layers.push(header.logo);
    if (header.clubNameSvg) layers.push({ input: header.clubNameSvg, blend: "over" });

    /** JPEG как у анонсов: Telegram показывает full-bleed без «белых полей» по бокам. */
    const jpeg = await base
      .composite(layers)
      .jpeg({ quality: 92, mozjpeg: true })
      .toBuffer();
    const meta = await sharp(jpeg).metadata();
    if (meta.width !== VOCAB_LAYOUT.width || meta.height !== VOCAB_LAYOUT.height) {
      return {
        ok: false,
        error: `Неверный размер карточки: ${meta.width}×${meta.height}, ожидалось ${VOCAB_LAYOUT.width}×${VOCAB_LAYOUT.height}.`,
      };
    }
    if (jpeg.length < 200) return { ok: false, error: "Сборка карточки дала слишком маленький файл." };
    return { ok: true, jpeg };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[vocabRenderer] renderVocabCard:", msg);
    return { ok: false, error: `Ошибка сборки карточки: ${msg}` };
  }
}

export async function createSelftestBackgroundBuffer(): Promise<Buffer> {
  return sharp({
    create: {
      width: VOCAB_LAYOUT.width,
      height: VOCAB_LAYOUT.height,
      channels: 3,
      background: { r: 72, g: 98, b: 120 },
    },
  })
    .png()
    .toBuffer();
}

export type VocabCaptionOpts = {
  topicTitle?: string;
  /** Глобальный номер первого слова на карточке (1 или 6). */
  startIndex?: number;
  /** Всего слов в комплекте (обычно 10). */
  totalWords?: number;
};

export function buildVocabCaption(words: VocabWordEntry[], topicOrOpts?: string | VocabCaptionOpts): string {
  const opts: VocabCaptionOpts =
    typeof topicOrOpts === "string" || topicOrOpts === undefined
      ? { topicTitle: topicOrOpts }
      : topicOrOpts;
  const startIndex = opts.startIndex ?? 1;
  const totalWords = opts.totalWords ?? words.length;
  const endIndex = startIndex + words.length - 1;

  const blocks = words.map((w, i) => {
    const n = startIndex + i;
    const lines = [w.armenian_word.trim()];
    if (w.transcription.trim()) lines.push(w.transcription.trim());
    if (w.russian_translation.trim()) lines.push(w.russian_translation.trim());
    return `${n}.\n${lines.join("\n")}`;
  });

  const range =
    words.length === totalWords && startIndex === 1
      ? `${totalWords} слов`
      : `слова ${startIndex}–${endIndex} из ${totalWords}`;
  const head = opts.topicTitle
    ? `🎓 ${range} — тема «${opts.topicTitle}». Повторите вслух!\n\n`
    : `🎓 ${range} на сегодня — повторите вслух!\n\n`;
  return head + blocks.join("\n\n");
}

/** Две карточки на одном фоне: слова 1–5 и 6–10. */
export async function renderVocabCardPair(
  words: VocabWordEntry[],
  backgroundBuffer: Buffer,
): Promise<
  | { ok: true; jpeg1: Buffer; jpeg2: Buffer; words1: VocabWordEntry[]; words2: VocabWordEntry[] }
  | { ok: false; error: string }
> {
  let parts: { first: VocabWordEntry[]; second: VocabWordEntry[] };
  try {
    parts = splitVocabWordsForTwoCards(words);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
  const img1 = await renderVocabCard(parts.first, backgroundBuffer);
  if (!img1.ok) return img1;
  const img2 = await renderVocabCard(parts.second, backgroundBuffer);
  if (!img2.ok) return img2;
  return {
    ok: true,
    jpeg1: img1.jpeg,
    jpeg2: img2.jpeg,
    words1: parts.first,
    words2: parts.second,
  };
}
