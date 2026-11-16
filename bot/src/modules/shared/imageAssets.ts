import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { ASSETS_BG_MOD1, ASSETS_BG_MOD2, ASSETS_TEMPLATES } from "./paths.js";

export async function listImageFiles(dir: string): Promise<string[]> {
  try {
    const names = await fs.readdir(dir);
    return names
      .filter((n) => /\.(jpe?g|png|webp)$/i.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  } catch {
    return [];
  }
}

export async function readAssetImage(relativePath: string): Promise<Buffer | null> {
  const full = path.join(path.dirname(ASSETS_BG_MOD1), "..", relativePath.replace(/^assets[/\\]/, ""));
  try {
    const buf = await fs.readFile(full);
    return buf.length > 32 ? buf : null;
  } catch {
    return null;
  }
}

/** Фон из папки модуля; если файлов нет — однотонный градиент 1080×1350. */
export async function loadBackgroundForModule(
  module: "mod1" | "mod2",
  preferredFilename?: string,
): Promise<Buffer> {
  const dir = module === "mod1" ? ASSETS_BG_MOD1 : ASSETS_BG_MOD2;
  const files = await listImageFiles(dir);
  let name = preferredFilename?.trim();
  if (name && !files.includes(name)) {
    const needle = name.toLowerCase();
    const alt = files.find((f) => f.toLowerCase() === needle);
    if (alt) name = alt;
  }
  if (!name && files.length) {
    name = files[Math.floor(Math.random() * files.length)]!;
  }
  if (name) {
    const full = path.join(dir, name);
    try {
      const buf = await fs.readFile(full);
      if (buf.length > 32) return buf;
      console.warn(`[imageAssets] Фон ${name} слишком мал (${buf.length} байт), путь: ${full}`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      console.warn(`[imageAssets] Не удалось прочитать фон ${name}: ${msg}`);
    }
  }
  return sharp({
    create: {
      width: 1080,
      height: 1350,
      channels: 3,
      background: module === "mod1" ? { r: 245, g: 236, b: 220 } : { r: 32, g: 48, b: 72 },
    },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
}

export async function loadTemplateOverlay(name: string): Promise<Buffer | null> {
  const p = path.join(ASSETS_TEMPLATES, name);
  try {
    const buf = await fs.readFile(p);
    return buf.length > 32 ? buf : null;
  } catch {
    return null;
  }
}
