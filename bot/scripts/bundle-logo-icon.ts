/**
 * Готовит assets/templates/logo-icon.png (только круг, без текста из PNG).
 * Запуск из bot/: npx tsx scripts/bundle-logo-icon.ts
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { extractLogoIconOnly } from "../src/modules/shared/clubLogo.js";
import { ASSETS_TEMPLATES, BOT_ROOT_DIR } from "../src/modules/shared/paths.js";

const botDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = process.env.VERNATUN_REPO_ROOT?.trim()
  ? path.resolve(process.env.VERNATUN_REPO_ROOT.trim())
  : path.resolve(botDir, "..");

async function resolveLogoSource(): Promise<string | null> {
  const logoDir = path.join(repoRoot, "logo");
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
  return null;
}

async function main(): Promise<void> {
  const src = await resolveLogoSource();
  if (!src) {
    console.warn("bundle-logo-icon: no logo in", path.join(repoRoot, "logo"));
    return;
  }
  const raw = await fs.readFile(src);
  const before = await sharp(raw).metadata();
  const icon = await extractLogoIconOnly(raw);
  const after = await sharp(icon).metadata();
  await fs.mkdir(ASSETS_TEMPLATES, { recursive: true });
  const dest = path.join(ASSETS_TEMPLATES, "logo-icon.png");
  await fs.writeFile(dest, icon);
  console.log(
    "OK bundle-logo-icon",
    path.basename(src),
    `${before.width}x${before.height}`,
    "→",
    `${after.width}x${after.height}`,
    "→",
    path.relative(BOT_ROOT_DIR, dest),
  );
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
