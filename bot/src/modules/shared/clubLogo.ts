import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { ASSETS_DIR } from "./paths.js";

/** Обработанный PNG с прозрачным фоном (готовится скриптом prepare-announce-backgrounds). */
export const CLUB_LOGO_PNG = path.join(ASSETS_DIR, "logo", "vernatun-logo.png");

/** Позиция логотипа на анонсе 1080×1350 — правый верхний угол с отступом. */
export const CLUB_LOGO_LAYOUT = {
  maxWidth: 200,
  marginTop: 36,
  marginRight: 40,
} as const;

let cachedLogoPng: Buffer | null | undefined;

function isBgWhite(r: number, g: number, b: number): boolean {
  return r >= 248 && g >= 248 && b >= 248;
}

/**
 * Прозрачность только у белого фона по краям (заливка с периметра),
 * чтобы не «вырезать» белые горы внутри эмблемы.
 */
export async function removeLightBackgroundToPng(input: Buffer): Promise<Buffer> {
  const { data, info } = await sharp(input)
    .rotate()
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { width, height } = info;
  const transparent = new Uint8Array(width * height);
  const queue: number[] = [];

  const idx = (x: number, y: number) => y * width + x;
  const tryPush = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = idx(x, y);
    if (transparent[i]) return;
    const o = i * 4;
    if (!isBgWhite(data[o]!, data[o + 1]!, data[o + 2]!)) return;
    transparent[i] = 1;
    queue.push(x, y);
  };

  for (let x = 0; x < width; x++) {
    tryPush(x, 0);
    tryPush(x, height - 1);
  }
  for (let y = 0; y < height; y++) {
    tryPush(0, y);
    tryPush(width - 1, y);
  }

  while (queue.length) {
    const y = queue.pop()!;
    const x = queue.pop()!;
    tryPush(x - 1, y);
    tryPush(x + 1, y);
    tryPush(x, y - 1);
    tryPush(x, y + 1);
  }

  for (let i = 0; i < width * height; i++) {
    if (transparent[i]) data[i * 4 + 3] = 0;
  }

  return sharp(data, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * logo-removebg-preview.png: круг сверху + текст «VERNATUN» в файле.
 * Нижняя граница круга — по альфа-каналу (не режем круг, текст снизу отбрасываем).
 */
function findCircleBottomRow(data: Buffer, width: number, height: number): number {
  const rowCounts: number[] = [];
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3]!;
      if (alpha > 24) count++;
    }
    rowCounts.push(count);
  }

  const scanLimit = Math.min(height, Math.round(width * 1.08));
  let peakRow = 0;
  let peakCount = 0;
  for (let y = 0; y < scanLimit; y++) {
    if (rowCounts[y]! > peakCount) {
      peakCount = rowCounts[y]!;
      peakRow = y;
    }
  }

  const threshold = Math.max(8, Math.round(peakCount * 0.12));
  let bottom = peakRow;
  for (let y = peakRow; y < scanLimit; y++) {
    if (rowCounts[y]! >= threshold) bottom = y;
  }
  const pad = Math.max(4, Math.round(width * 0.035));
  return Math.min(height - 1, bottom + pad);
}

export async function extractLogoIconOnly(buf: Buffer): Promise<Buffer> {
  const rotated = sharp(buf).rotate();
  const meta = await rotated.metadata();
  const w = meta.width ?? 1;
  const h = meta.height ?? 1;

  if (h <= w * 0.82) {
    return rotated.png().toBuffer();
  }

  const { data, info } = await rotated.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let cropH: number;
  if (h > w * 1.15) {
    cropH = Math.min(h, Math.round(w * 1.04));
  } else {
    cropH = findCircleBottomRow(data, info.width, info.height) + 1;
    cropH = Math.min(h, Math.max(Math.round(w * 0.52), Math.min(cropH, Math.round(w * 0.62))));
  }

  if (cropH >= h - 2) {
    return rotated.png().toBuffer();
  }
  return rotated.extract({ left: 0, top: 0, width: w, height: cropH }).png().toBuffer();
}

export async function loadClubLogoPng(): Promise<Buffer | null> {
  if (cachedLogoPng !== undefined) return cachedLogoPng;
  try {
    const raw = await fs.readFile(CLUB_LOGO_PNG);
    if (raw.length < 32) {
      cachedLogoPng = null;
      return null;
    }
    cachedLogoPng = raw;
    return raw;
  } catch {
    cachedLogoPng = null;
    return null;
  }
}

/** Масштабированный логотип для наложения на постер. */
export async function buildClubLogoOverlay(): Promise<Buffer | null> {
  const logo = await loadClubLogoPng();
  if (!logo) return null;
  const meta = await sharp(logo).metadata();
  const w = meta.width ?? 1;
  const h = meta.height ?? 1;
  const targetW = CLUB_LOGO_LAYOUT.maxWidth;
  const targetH = Math.max(1, Math.round((h / w) * targetW));
  return sharp(logo).resize(targetW, targetH, { fit: "inside" }).png().toBuffer();
}

export function clubLogoCompositePosition(
  canvasWidth: number,
  logoWidth: number,
  logoHeight: number,
): { left: number; top: number } {
  return {
    left: Math.max(0, canvasWidth - CLUB_LOGO_LAYOUT.marginRight - logoWidth),
    top: CLUB_LOGO_LAYOUT.marginTop,
  };
}
