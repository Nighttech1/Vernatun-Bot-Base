import { readCsvFile } from "../shared/csvIO.js";
import { listImageFiles } from "../shared/imageAssets.js";
import { ASSETS_BG_MOD1, BACKGROUNDS_CSV_PATH } from "../shared/paths.js";

/** Отсортированный список фонов модуля 1 (из CSV или папки assets/backgrounds_mod1). */
export async function listMod1BackgroundFilenames(): Promise<string[]> {
  try {
    const { rows } = await readCsvFile(BACKGROUNDS_CSV_PATH);
    const fromCsv = rows
      .filter((r) => (r.module ?? "").trim() === "mod1" && (r.filename ?? "").trim())
      .map((r) => r.filename!.trim());
    if (fromCsv.length) {
      return [...fromCsv].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    }
  } catch {
    /* fallback to directory */
  }
  return listImageFiles(ASSETS_BG_MOD1);
}

/** Имя файла фона по номеру: только `9.jpg` (или .jpeg/.png/.webp), без «10-й в списке». */
export function mod1BackgroundFilenameForNumber(num: number): string[] {
  if (num < 1) return [];
  const n = String(num);
  const padded = n.padStart(2, "0");
  return [
    `${n}.jpg`,
    `${n}.jpeg`,
    `${n}.png`,
    `${n}.webp`,
    `${padded}.jpg`,
    `${padded}.jpeg`,
    `${padded}.png`,
    `${padded}.webp`,
  ];
}

function numericPrefixFromFilename(name: string): number | null {
  const m = /^(\d{1,3})\./i.exec(name.trim());
  if (!m) return null;
  const n = parseInt(m[1] ?? "", 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

/** Фон по номеру — строго файл `N.jpg` (как в пронумерованной папке). */
export async function resolveMod1BackgroundByNumber(num: number): Promise<string | undefined> {
  const files = await listMod1BackgroundFilenames();
  if (!files.length || num < 1) return undefined;

  for (const cand of mod1BackgroundFilenameForNumber(num)) {
    const hit = files.find((f) => f.toLowerCase() === cand.toLowerCase());
    if (hit) {
      const prefix = numericPrefixFromFilename(hit);
      if (prefix != null && prefix !== num) continue;
      return hit;
    }
  }
  return undefined;
}

export type Mod1BackgroundPick =
  | { ok: true; filename: string | undefined; pickedBy: "preset" | "number" | "random" | "none" }
  | { ok: false; error: string };

export async function pickMod1BackgroundForAnnounce(options: {
  backgroundNumber?: number | null;
  presetFilename?: string;
}): Promise<Mod1BackgroundPick> {
  const num = options.backgroundNumber ?? null;
  if (num != null) {
    const files = await listMod1BackgroundFilenames();
    const resolved = await resolveMod1BackgroundByNumber(num);
    if (!resolved) {
      const hint =
        files.length > 0
          ? `Нужен файл ${num}.jpg среди фонов (сейчас в папке: ${files.length} файлов).`
          : "Папка фонов пуста — добавьте пронумерованные картинки 1.jpg, 2.jpg… в announce pictures.";
      return { ok: false, error: `Фон №${num} не найден (${num}.jpg). ${hint}` };
    }
    const prefix = numericPrefixFromFilename(resolved);
    if (prefix != null && prefix !== num) {
      return {
        ok: false,
        error: `Фон №${num}: найден ${resolved}, ожидался файл с номером ${num}.`,
      };
    }
    return { ok: true, filename: resolved, pickedBy: "number" };
  }

  const preset = options.presetFilename?.trim();
  if (preset) {
    return { ok: true, filename: preset, pickedBy: "preset" };
  }

  const random = await pickRandomForModule("mod1");
  return { ok: true, filename: random, pickedBy: random ? "random" : "none" };
}

function pickRandomForModule(module: "mod1" | "mod2"): Promise<string | undefined> {
  return readCsvFile(BACKGROUNDS_CSV_PATH)
    .then(({ rows }) => {
      const pool = rows.filter(
        (r) => (r.module ?? "").trim() === module && (r.filename ?? "").trim(),
      );
      if (!pool.length) return undefined;
      const pick = pool[Math.floor(Math.random() * pool.length)]!;
      return pick.filename?.trim();
    })
    .catch(() => undefined);
}

export async function pickRandomMod1BackgroundFilename(): Promise<string | undefined> {
  return pickRandomForModule("mod1");
}

export async function pickRandomMod2BackgroundFilename(): Promise<string | undefined> {
  return pickRandomForModule("mod2");
}
