/**
 * Подготовка фонов модуля 1 из «announce pictures» и логотипа из ../logo/.
 * Запуск из папки bot: npx tsx scripts/prepare-announce-backgrounds.ts
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { writeCsv } from "../src/modules/shared/csvIO.js";
import { removeLightBackgroundToPng } from "../src/modules/shared/clubLogo.js";
import { CLUB_LOGO_PNG, extractLogoIconOnly } from "../src/modules/shared/clubLogo.js";
import {
  ASSETS_BG_MOD1,
  ASSETS_FONTS,
  BACKGROUNDS_CSV_PATH,
  BOT_ROOT_DIR,
} from "../src/modules/shared/paths.js";
import { ANNOUNCE_FONT_FILE } from "../src/modules/shared/announceFont.js";

const TARGET_W = 1080;
const TARGET_H = 1350;
const TARGET_RATIO = TARGET_W / TARGET_H;

const botDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = process.env.VERNATUN_REPO_ROOT?.trim()
  ? path.resolve(process.env.VERNATUN_REPO_ROOT.trim())
  : path.resolve(botDir, "..");
const sourceDir = path.join(repoRoot, "announce pictures");
const logoDir = path.join(repoRoot, "logo");

async function resolveLogoSource(): Promise<string | null> {
  const preferred = ["logo-removebg-preview.png", "logo.png", "logo.jpg", "logo.jpeg", "logo.webp"];
  for (const name of preferred) {
    const p = path.join(logoDir, name);
    try {
      await fs.access(p);
      return p;
    } catch {
      /* next */
    }
  }
  try {
    const entries = await fs.readdir(logoDir);
    const png = entries.find((f) => /\.png$/i.test(f));
    if (png) return path.join(logoDir, png);
  } catch {
    /* no dir */
  }
  return null;
}

function slugify(name: string): string {
  const base = path.basename(name, path.extname(name));
  return base
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "bg";
}

/** Номер только у «чисто цифровых» имён: `9.webp` → 9; `IMG_3948` — нет. */
function leadingNumberFromFilename(file: string): number | null {
  const base = path.basename(file, path.extname(file));
  if (!/^\d+$/.test(base)) return null;
  const n = parseInt(base, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

function sortAnnounceSourceFiles(files: string[]): string[] {
  return [...files].sort((a, b) => {
    const na = leadingNumberFromFilename(a);
    const nb = leadingNumberFromFilename(b);
    if (na != null && nb != null && na !== nb) return na - nb;
    if (na != null && nb == null) return -1;
    if (na == null && nb != null) return 1;
    return a.localeCompare(b, undefined, { numeric: true });
  });
}

async function cropTo45AndResize(input: Buffer): Promise<{ buffer: Buffer; meta: string }> {
  const rotated = sharp(input).rotate();
  const meta = await rotated.metadata();
  let w = meta.width ?? 1;
  let h = meta.height ?? 1;

  let cropW = w;
  let cropH = h;
  let left = 0;
  let top = 0;
  const ratio = w / h;
  if (ratio > TARGET_RATIO) {
    cropW = Math.round(h * TARGET_RATIO);
    left = Math.floor((w - cropW) / 2);
  } else if (ratio < TARGET_RATIO) {
    cropH = Math.round(w / TARGET_RATIO);
    top = Math.floor((h - cropH) / 2);
  }

  const out = await rotated
    .extract({ left, top, width: cropW, height: cropH })
    .resize(TARGET_W, TARGET_H, { fit: "fill" })
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();

  return {
    buffer: out,
    meta: `${w}x${h} → crop ${cropW}x${cropH} → ${TARGET_W}x${TARGET_H}`,
  };
}

/** Удаляем старые slug-файлы (beautiful-city-yerevan.jpg и т.д.) — остаются только N.jpg. */
async function cleanBackgroundsMod1(): Promise<void> {
  await fs.mkdir(ASSETS_BG_MOD1, { recursive: true });
  const entries = await fs.readdir(ASSETS_BG_MOD1);
  for (const name of entries) {
    if (/\.(jpe?g|png|webp)$/i.test(name)) {
      await fs.unlink(path.join(ASSETS_BG_MOD1, name));
    }
  }
}

async function processBackgrounds(): Promise<string[]> {
  await cleanBackgroundsMod1();
  const entries = await fs.readdir(sourceDir);
  const all = entries.filter((f) => /\.(jpe?g|png|webp)$/i.test(f));
  const numbered = sortAnnounceSourceFiles(all.filter((f) => leadingNumberFromFilename(f) != null));
  const other = sortAnnounceSourceFiles(all.filter((f) => leadingNumberFromFilename(f) == null));
  const written: string[] = [];
  const usedOut = new Set<string>();
  let fallbackIndex = 1;

  const writeOne = async (file: string, outName: string) => {
    const src = path.join(sourceDir, file);
    const raw = await fs.readFile(src);
    const { buffer, meta } = await cropTo45AndResize(raw);
    await fs.writeFile(path.join(ASSETS_BG_MOD1, outName), buffer);
    if (!usedOut.has(outName)) {
      written.push(outName);
      usedOut.add(outName);
    }
    console.log(`  OK ${file} (${meta}) → ${outName}`);
  };

  for (const file of numbered) {
    const n = leadingNumberFromFilename(file)!;
    await writeOne(file, `${n}.jpg`);
  }

  for (const file of other) {
    while (usedOut.has(`${fallbackIndex}.jpg`)) fallbackIndex += 1;
    const outName = `${fallbackIndex}.jpg`;
    fallbackIndex += 1;
    await writeOne(file, outName);
  }
  return written;
}

async function processLogo(): Promise<void> {
  await fs.mkdir(path.dirname(CLUB_LOGO_PNG), { recursive: true });
  const src = await resolveLogoSource();
  if (!src) {
    throw new Error(`Нет файла логотипа в ${logoDir}`);
  }
  const raw = await fs.readFile(src);
  const meta = await sharp(raw).metadata();
  let png: Buffer;
  if (meta.hasAlpha || /\.png$/i.test(src)) {
    png = await sharp(raw).rotate().png().toBuffer();
    console.log(`  OK logo (PNG с прозрачностью, без вырезания фона) ← ${path.basename(src)}`);
  } else {
    png = await removeLightBackgroundToPng(raw);
    console.log(`  OK logo (вырезан белый фон) ← ${path.basename(src)}`);
  }
  await fs.writeFile(CLUB_LOGO_PNG, png);
  const m = await sharp(png).metadata();
  console.log(`  → ${path.relative(BOT_ROOT_DIR, CLUB_LOGO_PNG)} (${m.width}x${m.height} PNG)`);

  const templatesDir = path.join(BOT_ROOT_DIR, "assets", "templates");
  await fs.mkdir(templatesDir, { recursive: true });
  const templateLogo = path.join(templatesDir, "logo.png");
  const logoForPoster = await sharp(png)
    .resize(200, undefined, { fit: "inside" })
    .png()
    .toBuffer();
  await fs.writeFile(templateLogo, logoForPoster);
  console.log(`  → ${path.relative(BOT_ROOT_DIR, templateLogo)} (для постера mod1)`);

  const iconOnly = await extractLogoIconOnly(png);
  const iconPath = path.join(templatesDir, "logo-icon.png");
  await fs.writeFile(iconPath, iconOnly);
  const im = await sharp(iconOnly).metadata();
  console.log(`  → ${path.relative(BOT_ROOT_DIR, iconPath)} (${im.width}x${im.height}, только круг)`);
}

async function processFont(): Promise<void> {
  await fs.mkdir(ASSETS_FONTS, { recursive: true });
  const bodoniDest = path.join(ASSETS_FONTS, "bodoni.ttf");
  const bodoniSources = [
    path.join(ASSETS_FONTS, "bodoni.ttf"),
    path.join(repoRoot, "fonts", "bodoni.ttf"),
    path.join(logoDir, "bodoni.ttf"),
  ];
  for (const src of bodoniSources) {
    try {
      await fs.access(src);
      if (src !== bodoniDest) await fs.copyFile(src, bodoniDest);
      const st = await fs.stat(bodoniDest);
      console.log(`  OK bodoni ← ${src} (${st.size} bytes)`);
      break;
    } catch {
      /* try next */
    }
  }

  const dest = ANNOUNCE_FONT_FILE;
  const sources = [
    path.join(repoRoot, "fonts", "CenturyGothic.ttf"),
    path.join(repoRoot, "fonts", "GOTHIC.TTF"),
    path.join(logoDir, "CenturyGothic.ttf"),
    process.platform === "win32" ? "C:\\Windows\\Fonts\\GOTHIC.TTF" : "",
    "/usr/share/fonts/truetype/msttcorefonts/Gothic.ttf",
    "/usr/share/fonts/truetype/msttcorefonts/century_gothic.ttf",
  ].filter(Boolean);

  for (const src of sources) {
    try {
      await fs.access(src);
      await fs.copyFile(src, dest);
      const st = await fs.stat(dest);
      console.log(`  OK font ← ${src} (${st.size} bytes)`);
      return;
    } catch {
      /* try next */
    }
  }

  try {
    await fs.access(dest);
    const st = await fs.stat(dest);
    console.log(`  OK font (уже в assets): ${path.relative(BOT_ROOT_DIR, dest)} (${st.size} bytes)`);
  } catch {
    console.warn("  WARN: Century Gothic не найден — на постере будет системный fallback-шрифт");
  }
}

async function updateBackgroundsCsv(mod1Files: string[]): Promise<void> {
  const mod1Rows = mod1Files.map((filename) => ({
    filename,
    module: "mod1",
  }));
  const mod2Rows = [{ filename: "default-mod2.jpg", module: "mod2" }];
  await writeCsv(
    BACKGROUNDS_CSV_PATH,
    ["filename", "module"],
    [...mod1Rows, ...mod2Rows],
  );
  console.log(`  OK backgrounds.csv: ${mod1Rows.length} mod1 + ${mod2Rows.length} mod2`);
}

async function main(): Promise<void> {
  console.log("=== Шрифт Century Gothic ===");
  await processFont();

  console.log("\n=== Логотип ===");
  await processLogo();

  console.log("\n=== Фоны announce pictures → backgrounds_mod1 ===");
  const files = await processBackgrounds();
  if (files.length === 0) {
    console.error("Нет картинок в", sourceDir);
    process.exit(1);
  }

  await updateBackgroundsCsv(files);
  console.log("\nГотово:", files.length, "фонов в", ASSETS_BG_MOD1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
