import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const defaultPath = path.join(botRootDir, "data", "guest_private_intro_seen.json");

/** Для selftest: GUEST_PRIVATE_INTRO_SEEN переопределяет путь. */
export function resolveGuestPrivateIntroSeenPath(): string {
  const o = process.env.GUEST_PRIVATE_INTRO_SEEN?.trim();
  return o || defaultPath;
}

let cache: Set<number> | null = null;

async function loadCache(): Promise<Set<number>> {
  if (cache) return cache;
  const filePath = resolveGuestPrivateIntroSeenPath();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  try {
    const raw = await fs.readFile(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cache = new Set(parsed.filter((x): x is number => typeof x === "number" && x > 0));
      return cache;
    }
  } catch {
    /* новый файл */
  }
  cache = new Set();
  return cache;
}

async function persistCache(): Promise<void> {
  const filePath = resolveGuestPrivateIntroSeenPath();
  const ids = cache ? [...cache].sort((a, b) => a - b) : [];
  await fs.writeFile(filePath, JSON.stringify(ids), "utf8");
}

export async function hasGuestPrivateIntro(uid: number): Promise<boolean> {
  const set = await loadCache();
  return set.has(uid);
}

export async function markGuestPrivateIntro(uid: number): Promise<void> {
  const set = await loadCache();
  if (set.has(uid)) return;
  set.add(uid);
  await persistCache();
}

/** Сброс кэша (selftest). */
export function resetGuestPrivateIntroCacheForTests(): void {
  cache = null;
}
