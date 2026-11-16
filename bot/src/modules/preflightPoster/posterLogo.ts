import sharp from "sharp";
import { CLUB_LOGO_LAYOUT } from "../shared/clubLogo.js";

export type PosterBounds = { left: number; top: number; width: number; height: number };
export type PosterLogoMetadata = {
  variant: "black" | "white";
  bounds: PosterBounds;
  wordmarkTop: number;
  wordmarkBounds: PosterBounds;
};

async function inspectLogo(logo: Buffer) {
  const { data, info } = await sharp(logo).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const rows: number[] = [];
  for (let y = 0; y < info.height; y++) {
    let count = 0;
    for (let x = 0; x < info.width; x++) if (data[(y * info.width + x) * 4 + 3]! > 8) count++;
    rows.push(count);
  }
  // Find the transparent separator after the emblem. Never guess a cut through it.
  let cutoff = -1;
  const firstVisible = rows.findIndex(count => count > 0);
  if (firstVisible < 0) throw new Error("Empty logo");
  let gapStart = -1;
  for (let y = firstVisible; y < Math.floor(info.height * 0.78); y++) {
    if (rows[y] === 0) {
      if (gapStart < 0) gapStart = y;
    } else {
      if (gapStart >= info.height * 0.45 && y - gapStart >= 3 &&
          rows.slice(y, Math.min(info.height, y + 60)).some(count => count >= info.width * 0.2)) {
        cutoff = y;
        break;
      }
      gapStart = -1;
    }
  }
  if (cutoff < 0) throw new Error("Unable to separate logo wordmark from emblem");
  let minX = info.width, maxX = -1, minY = info.height, maxY = -1;
  for (let y = cutoff; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * 4 + 3]! <= 8) continue;
    minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y);
  }
  if (maxX < minX || maxY < minY) throw new Error("Missing wordmark pixels");
  return { data, width: info.width, height: info.height, wordmarkTop: cutoff,
    wordmarkNativeBounds: { left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 } };
}

/** All alpha and emblem RGBA remain exact; only the two wordmark lines change. */
export async function recolorClubWordmark(logo: Buffer, variant: "black" | "white") {
  const inspected = await inspectLogo(logo);
  const data = Buffer.from(inspected.data);
  const value = variant === "white" ? 255 : 0;
  for (let y = inspected.wordmarkTop; y < inspected.height; y++) for (let x = 0; x < inspected.width; x++) {
    const p = (y * inspected.width + x) * 4;
    if (data[p + 3] === 0) continue;
    data[p] = value; data[p + 1] = value; data[p + 2] = value;
  }
  const png = await sharp(data, { raw: { width: inspected.width, height: inspected.height, channels: 4 } }).png().toBuffer();
  return { png, wordmarkTop: inspected.wordmarkTop, wordmarkNativeBounds: inspected.wordmarkNativeBounds };
}

function luminance(r: number, g: number, b: number): number {
  const linear = (value: number) => { const c = value / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** Compare contrast at actual glyph positions, rather than an arbitrary corner. */
export async function chooseWordmarkVariant(posterPng: Buffer, logo: Buffer): Promise<"black" | "white"> {
  const inspected = await inspectLogo(logo);
  const poster = await sharp(posterPng).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const scale = CLUB_LOGO_LAYOUT.maxWidth / inspected.width;
  const left = poster.info.width - CLUB_LOGO_LAYOUT.marginRight - CLUB_LOGO_LAYOUT.maxWidth;
  let black = 0, white = 0, weight = 0;
  for (let y = inspected.wordmarkTop; y < inspected.height; y++) for (let x = 0; x < inspected.width; x++) {
    const alpha = inspected.data[(y * inspected.width + x) * 4 + 3]! / 255;
    if (alpha < 0.04) continue;
    const px = Math.min(poster.info.width - 1, Math.max(0, Math.floor(left + (x + 0.5) * scale)));
    const py = Math.min(poster.info.height - 1, Math.max(0, Math.floor(CLUB_LOGO_LAYOUT.marginTop + (y + 0.5) * scale)));
    const p = (py * poster.info.width + px) * poster.info.channels;
    const l = luminance(poster.data[p]!, poster.data[p + 1]!, poster.data[p + 2]!);
    black += ((l + 0.05) / 0.05) * alpha;
    white += (1.05 / (l + 0.05)) * alpha;
    weight += alpha;
  }
  if (!weight) throw new Error("No wordmark contrast samples");
  return black >= white ? "black" : "white";
}

/** Keep the complete native poster. Padding uses an average of its edge colors. */
export async function containAnnouncePoster(source: Buffer) {
  const normalized = await sharp(source, { limitInputPixels: 40_000_000 }).rotate().ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let r = 0, g = 0, b = 0, weight = 0;
  const sample = (x: number, y: number) => {
    const p = (y * normalized.info.width + x) * 4;
    const alpha = normalized.data[p + 3]! / 255;
    r += normalized.data[p]! * alpha; g += normalized.data[p + 1]! * alpha; b += normalized.data[p + 2]! * alpha; weight += alpha;
  };
  for (let x = 0; x < normalized.info.width; x++) { sample(x, 0); sample(x, normalized.info.height - 1); }
  for (let y = 1; y < normalized.info.height - 1; y++) { sample(0, y); sample(normalized.info.width - 1, y); }
  const background = { r: Math.round(weight ? r / weight : 23), g: Math.round(weight ? g / weight : 23), b: Math.round(weight ? b / weight : 23), alpha: 1 };
  const png = await sharp(normalized.data, { raw: { width: normalized.info.width, height: normalized.info.height, channels: 4 } })
    .resize(1080, 1350, { fit: "contain", position: "centre", background }).png().toBuffer();
  return { png, background, source: { width: normalized.info.width, height: normalized.info.height } };
}
