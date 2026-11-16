import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const defaultPath = path.join(botRootDir, "data", "invite_audience_mode.json");

function resolvePath(): string {
  const o = process.env.BROADCASTER_INVITE_AUDIENCE?.trim();
  return o || defaultPath;
}

/** Кому уходит рассылка приглашений в личку. */
export type InviteAudienceMode = "all" | "creator_only";

type Store = { mode: InviteAudienceMode };

/** Пока файл не создан — только создатель (безопасный тест; «Анонсы всем» включает базу). */
export const DEFAULT_INVITE_AUDIENCE_MODE: InviteAudienceMode = "creator_only";

export function parseInviteAudienceMode(raw: unknown): InviteAudienceMode | null {
  if (raw === "all" || raw === "creator_only") return raw;
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (s === "all" || s === "всем" || s === "everyone") return "all";
  if (
    s === "creator_only" ||
    s === "creator" ||
    s === "test" ||
    s === "тест" ||
    s === "создатель" ||
    s === "только_создателю"
  ) {
    return "creator_only";
  }
  return null;
}

export function formatInviteAudienceModeRu(mode: InviteAudienceMode): string {
  if (mode === "creator_only") return "только создателю (тест)";
  return "всем из базы семьи";
}

async function readStore(): Promise<Store> {
  try {
    const raw = await fs.readFile(resolvePath(), "utf8");
    const parsed = JSON.parse(raw) as { mode?: unknown };
    const mode = parseInviteAudienceMode(parsed?.mode);
    if (mode) return { mode };
  } catch {
    /* нет файла / битый JSON */
  }
  return { mode: DEFAULT_INVITE_AUDIENCE_MODE };
}

export async function getInviteAudienceMode(): Promise<InviteAudienceMode> {
  return (await readStore()).mode;
}

export async function setInviteAudienceMode(mode: InviteAudienceMode): Promise<void> {
  const p = resolvePath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  const store: Store = { mode };
  await fs.writeFile(p, JSON.stringify(store, null, 2), "utf8");
}
