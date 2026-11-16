import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { ANNOUNCE_FONT_FAMILY, loadAnnounceFontFaceSvgDef } from "../shared/announceFont.js";
import { loadBackgroundForModule } from "../shared/imageAssets.js";
import { ASSETS_TEMPLATES, DATA_DIR, BOT_ROOT_DIR } from "../shared/paths.js";
import { extractLogoIconOnly, loadClubLogoPng } from "../shared/clubLogo.js";
import type { AnnounceLlmJson, PromoImageData } from "./types.js";
import { announceFieldsToPromoData, DEFAULT_ANNOUNCE_FOOTER } from "./types.js";

export { DEFAULT_ANNOUNCE_FOOTER } from "./types.js";

/** Калибровка постера 4:5 (1080×1350) — все координаты и кегли здесь. */
export const PROMO_LAYOUT = {
  width: 1080,
  height: 1350,
  /** Цвет всего текста на постере. */
  textColor: "#FDF4E3",
  /** Затемнение фона: alpha 0–255 (Pillow fill alpha=150). */
  overlayAlpha: 150,
  /** Круглая эмблема; подпись клуба — отдельным слоем после затемнения. */
  logoIconMaxWidth: 240,
  logoBlockTopY: 48,
  clubNameSize: 40,
  clubNameLineGap: 8,
  clubNameGapAfterIcon: 24,
  clubNameLines: ["VERNATUN", "ARMENIAN CLUB"] as const,
  titleSize: 90,
  subtitleSize: 45,
  infoTextSize: 35,
  footerSize: 30,
  /** Базовые Y до опуска; итоговая позиция = base + titleSize × mainTextDropInCapHeights. */
  titleYBase: 520,
  subtitleYBase: 780,
  /** Опуск вниз в «высотах заглавной буквы» (1 = ровно titleSize, 90 px при кегле 90). */
  mainTextDropInCapHeights: 1,
  infoY: 1020,
  footerY: 1295,
  /** Горизонтальные отступы основного текста (заголовок + подзаголовок). */
  mainTextMarginX: 100,
  /** Ширина каждой из трёх колонок «дата / время / место» внизу. */
  infoTextColumnWidth: 320,
  infoMarginX: 28,
  infoGap: 16,
  /** Макс. строк в колонках дата / время / место (больше — длинный адрес не обрезается). */
  infoDateMaxLines: 4,
  infoTimeMaxLines: 3,
  infoLocationMaxLines: 5,
} as const;

export const MOD1_DRAFT_JPG = path.join(DATA_DIR, "mod1_draft.jpg");

function mainTextColumnWidth(): number {
  return PROMO_LAYOUT.width - PROMO_LAYOUT.mainTextMarginX * 2;
}

function mainTextDropPx(): number {
  return PROMO_LAYOUT.titleSize * PROMO_LAYOUT.mainTextDropInCapHeights;
}

function titleAnchorY(): number {
  return PROMO_LAYOUT.titleYBase + mainTextDropPx();
}

function subtitleAnchorY(): number {
  return PROMO_LAYOUT.subtitleYBase + mainTextDropPx();
}

type TextTier = "title" | "subtitle" | "info";

/** Консервативная ширина символа Bodoni (чтобы текст не вылезал за край). */
function charWidthPx(fontSize: number, tier: TextTier): number {
  const factor = tier === "title" ? 0.72 : tier === "subtitle" ? 0.58 : 0.52;
  return fontSize * factor;
}

function maxCharsForColumn(columnWidthPx: number, fontSize: number, tier: TextTier): number {
  return Math.max(4, Math.floor(columnWidthPx / charWidthPx(fontSize, tier)));
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (next.length > maxChars && line) {
      lines.push(line);
      line = w.length > maxChars ? w.slice(0, maxChars - 1) + "…" : w;
    } else if (w.length > maxChars && !line) {
      lines.push(w.slice(0, maxChars - 1) + "…");
      line = "";
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines.slice(0, maxLines);
}

function lineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.15);
}

function multilineText(
  cx: number,
  anchorY: number,
  lines: string[],
  fontSize: number,
  fontFamily: string,
  fill: string,
  fontWeight = "400",
  clipPathId?: string,
): string {
  if (!lines.length) return "";
  const lh = lineHeight(fontSize);
  const startY = anchorY - ((lines.length - 1) * lh) / 2;
  const tspans = lines
    .map((ln, i) => `<tspan x="${cx}" dy="${i === 0 ? 0 : lh}">${escapeXml(ln)}</tspan>`)
    .join("");
  const clipAttr = clipPathId ? ` clip-path="url(#${clipPathId})"` : "";
  return `<text x="${cx}" y="${startY}" text-anchor="middle" font-family="${fontFamily}" font-size="${fontSize}" font-weight="${fontWeight}" fill="${fill}"${clipAttr}>${tspans}</text>`;
}

function infoColumnCenters(): number[] {
  const L = PROMO_LAYOUT;
  const inner = L.width - L.infoMarginX * 2;
  const colW = Math.floor((inner - L.infoGap * 2) / 3);
  return [0, 1, 2].map((i) => L.infoMarginX + i * (colW + L.infoGap) + colW / 2);
}

function buildOverlaySvg(): string {
  const L = PROMO_LAYOUT;
  const overlayOpacity = (L.overlayAlpha / 255).toFixed(3);
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  <rect width="100%" height="100%" fill="rgba(0,0,0,${overlayOpacity})"/>
</svg>`;
}

async function extractIconFromCombinedAsset(buf: Buffer): Promise<Buffer> {
  return extractLogoIconOnly(buf);
}

/** Иконка клуба для постера mod1 и карточки слов mod2. */
export async function loadPromoLogoIcon(): Promise<Buffer | null> {
  const iconOnlyPath = path.join(ASSETS_TEMPLATES, "logo-icon.png");
  try {
    const buf = await fs.readFile(iconOnlyPath);
    if (buf.length > 32) return buf;
  } catch {
    /* fallback */
  }

  const candidates = [
    path.join(BOT_ROOT_DIR, "..", "logo", "logo-removebg-preview.png"),
    path.join(BOT_ROOT_DIR, "..", "logo", "logo.png"),
    path.join(ASSETS_TEMPLATES, "logo.png"),
    path.join(ASSETS_TEMPLATES, "vernatun-logo.png"),
  ];
  for (const p of candidates) {
    try {
      const buf = await fs.readFile(p);
      if (buf.length <= 32) continue;
      return extractLogoIconOnly(buf);
    } catch {
      /* next */
    }
  }
  try {
    const buf = await loadClubLogoPng();
    if (!buf) return null;
    return extractLogoIconOnly(buf);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.warn("[preflightPoster] Иконка логотипа недоступна:", msg);
    return null;
  }
}

export function buildClubNameSvg(
  iconBottomY: number,
  fontFamily: string,
  fontDef: string,
): string {
  const L = PROMO_LAYOUT;
  const cx = L.width / 2;
  const startY = iconBottomY + L.clubNameGapAfterIcon + L.clubNameSize;
  const lines = [...L.clubNameLines];
  const lh = L.clubNameSize + L.clubNameLineGap;
  const nameBlocks = lines
    .map((ln, i) => {
      const y = startY + i * lh;
      return `<text x="${cx}" y="${y}" text-anchor="middle" font-family="${fontFamily}" font-size="${L.clubNameSize}" font-weight="400" fill="${L.textColor}">${escapeXml(ln)}</text>`;
    })
    .join("\n  ");
  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  ${fontDef}
  ${nameBlocks}
</svg>`;
}

function buildTextSvg(data: PromoImageData, fontFamily: string, fontDef: string): string {
  const L = PROMO_LAYOUT;
  const cx = L.width / 2;
  const colW = mainTextColumnWidth();
  const mx = L.mainTextMarginX;

  const titleMaxChars = maxCharsForColumn(colW, L.titleSize, "title");
  const subtitleMaxChars = maxCharsForColumn(colW, L.subtitleSize, "subtitle");
  const infoMaxChars = maxCharsForColumn(L.infoTextColumnWidth, L.infoTextSize, "info");

  const titleLines = wrapLines(data.title, titleMaxChars, 5);
  const subtitleLines = wrapLines(data.subtitle, subtitleMaxChars, 4);

  const dateValue = data.date.trim().toLowerCase();
  const dateLabel = dateValue.startsWith("дата") ? dateValue : `Дата: ${dateValue}`;
  const timeLabel = data.time.trim().toLowerCase().startsWith("время")
    ? data.time
    : `Время: ${data.time}`;
  const locationRaw = data.location.trim().toLowerCase().startsWith("место")
    ? data.location
    : `Место: ${data.location}`;

  const infoCenters = infoColumnCenters();
  const infoTexts = [
    wrapLines(dateLabel, infoMaxChars, L.infoDateMaxLines),
    wrapLines(timeLabel, infoMaxChars, L.infoTimeMaxLines),
    wrapLines(locationRaw, infoMaxChars, L.infoLocationMaxLines),
  ];

  const infoSvg = infoCenters
    .map((colCx, i) =>
      multilineText(colCx, L.infoY, infoTexts[i] ?? [], L.infoTextSize, fontFamily, L.textColor),
    )
    .join("\n  ");

  const footerRaw = (data.footer ?? "").trim() || DEFAULT_ANNOUNCE_FOOTER;
  const footerMaxChars = maxCharsForColumn(colW, L.footerSize, "info");
  const footerLines = wrapLines(footerRaw, footerMaxChars, 2);

  const titleY = titleAnchorY();
  const subtitleY = subtitleAnchorY();

  const titleClipH = lineHeight(L.titleSize) * 5 + 20;
  const subtitleClipH = lineHeight(L.subtitleSize) * 4 + 20;
  const clipDefs = `
  <clipPath id="titleClip"><rect x="${mx}" y="${titleY - Math.round(titleClipH / 2)}" width="${colW}" height="${titleClipH}"/></clipPath>
  <clipPath id="subtitleClip"><rect x="${mx}" y="${subtitleY - Math.round(subtitleClipH / 2)}" width="${colW}" height="${subtitleClipH}"/></clipPath>`;

  const defsBlock = fontDef
    ? fontDef.replace("</defs>", `${clipDefs}\n</defs>`)
    : `<defs>${clipDefs}\n</defs>`;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${L.width}" height="${L.height}">
  ${defsBlock}
  ${multilineText(cx, titleY, titleLines, L.titleSize, fontFamily, L.textColor, "400", "titleClip")}
  ${multilineText(cx, subtitleY, subtitleLines, L.subtitleSize, fontFamily, L.textColor, "400", "subtitleClip")}
  ${infoSvg}
  ${multilineText(cx, L.footerY, footerLines, L.footerSize, fontFamily, L.textColor, "400")}
</svg>`;
}

async function buildPromoImageBuffer(
  data: PromoImageData,
): Promise<{ ok: true; buffer: Buffer } | { ok: false; error: string }> {
  try {
    const bg = await loadBackgroundForModule("mod1", data.bg_filename);
    const base = sharp(bg).rotate().resize(PROMO_LAYOUT.width, PROMO_LAYOUT.height, {
      fit: "cover",
      position: "centre",
    });

    const fontDef = await loadAnnounceFontFaceSvgDef();
    const fontFamily = fontDef ? ANNOUNCE_FONT_FAMILY : "'Bodoni MT', 'Didot', serif";
    if (!fontDef) {
      console.warn("[preflightPoster] bodoni.ttf не встроен — fallback serif");
    }

    /** Порядок: фон → затемнение → иконка → название клуба → основной текст. */
    const composites: sharp.OverlayOptions[] = [
      { input: Buffer.from(buildOverlaySvg(), "utf-8"), blend: "over" },
    ];

    let iconBottomY = PROMO_LAYOUT.logoBlockTopY;

    try {
      const logoRaw = await loadPromoLogoIcon();
      if (logoRaw) {
        const logo = await sharp(logoRaw)
          .resize(PROMO_LAYOUT.logoIconMaxWidth, undefined, { fit: "inside" })
          .png()
          .toBuffer();
        const meta = await sharp(logo).metadata();
        const lw = meta.width ?? PROMO_LAYOUT.logoIconMaxWidth;
        const lh = meta.height ?? 80;
        const left = Math.round((PROMO_LAYOUT.width - lw) / 2);
        const top = PROMO_LAYOUT.logoBlockTopY;
        iconBottomY = top + lh;
        composites.push({ input: logo, left, top, blend: "over" });
      } else {
        console.warn("[preflightPoster] Иконка не найдена — постер без шапки");
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn("[preflightPoster] Ошибка загрузки иконки:", msg);
    }

    composites.push({
      input: Buffer.from(buildClubNameSvg(iconBottomY, fontFamily, fontDef), "utf-8"),
      blend: "over",
    });

    const textSvg = buildTextSvg(data, fontFamily, fontDef);
    composites.push({ input: Buffer.from(textSvg, "utf-8"), blend: "over" });

    const jpeg = await base.composite(composites).jpeg({ quality: 92 }).toBuffer();
    if (jpeg.length < 200) {
      return { ok: false, error: "Слишком маленький JPEG после сборки постера." };
    }
    return { ok: true, buffer: jpeg };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[preflightPoster] buildPromoImageBuffer:", msg);
    return { ok: false, error: `Ошибка сборки постера: ${msg}` };
  }
}

/**
 * Собирает вертикальный постер 1080×1350 и сохраняет в data/mod1_draft.jpg.
 */
export async function generatePromoImage(
  data: PromoImageData,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const built = await buildPromoImageBuffer(data);
  if (!built.ok) return built;

  try {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(MOD1_DRAFT_JPG, built.buffer);
    console.log("[preflightPoster] Постер сохранён:", MOD1_DRAFT_JPG);
    return { ok: true, path: MOD1_DRAFT_JPG };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    console.error("[preflightPoster] Не удалось сохранить mod1_draft.jpg:", msg);
    return { ok: false, error: msg };
  }
}

/** Обратная совместимость для префлайта: возвращает JPEG-буфер. */
export async function renderAnnouncePoster(
  fields: AnnounceLlmJson,
  bgFilename?: string,
): Promise<{ ok: true; png: Buffer } | { ok: false; error: string }> {
  const promo = announceFieldsToPromoData(fields, bgFilename);
  const saved = await generatePromoImage(promo);
  if (!saved.ok) return saved;
  try {
    const buffer = await fs.readFile(saved.path);
    return { ok: true, png: buffer };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, error: msg };
  }
}
