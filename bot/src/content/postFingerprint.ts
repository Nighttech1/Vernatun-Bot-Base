import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

/** Сколько хешей хранить (полный текст + начало дают до 2 записей на пост). */
const MAX_RECENT_ENTRIES = 24;

function asStringArray(json: unknown): string[] {
  if (!Array.isArray(json)) return [];
  return json.filter((x): x is string => typeof x === "string" && x.length > 0);
}

/** Нормализация текста для сравнения «похожести» (не для показа людям). */
export function normalizePostForFingerprint(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[«»"""'''„]/g, '"')
    .replace(/[.,!?;:…]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function fingerprintHash(normalized: string): string {
  return createHash("sha256").update(normalized).digest("hex");
}

export function postTextFingerprint(text: string): string {
  return fingerprintHash(normalizePostForFingerprint(text));
}

/** Хеш начала поста — ловит «одинаковое вступление», даже если конец чуть другой. */
export function postOpeningFingerprint(text: string): string | null {
  const norm = normalizePostForFingerprint(text);
  if (norm.length < 32) return null;
  const slice = norm.slice(0, Math.min(160, norm.length));
  return fingerprintHash(slice);
}

export async function getRecentPostHashes(prisma: PrismaClient): Promise<string[]> {
  const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
  return asStringArray(cfg?.recentPostNormHashesJson);
}

export async function isRecentDuplicatePost(prisma: PrismaClient, text: string): Promise<boolean> {
  const full = postTextFingerprint(text);
  const open = postOpeningFingerprint(text);
  const recent = await getRecentPostHashes(prisma);
  if (recent.includes(full)) return true;
  if (open && recent.includes(open)) return true;
  return false;
}

export async function rememberPublishedPostFingerprint(
  prisma: PrismaClient,
  text: string,
): Promise<void> {
  const full = postTextFingerprint(text);
  const open = postOpeningFingerprint(text);
  const prev = await getRecentPostHashes(prisma);
  const merged = [full, ...(open && open !== full ? [open] : []), ...prev.filter((x) => x !== full && x !== open)];
  const next = merged.slice(0, MAX_RECENT_ENTRIES);
  await prisma.contentConfig.update({
    where: { id: 1 },
    data: { recentPostNormHashesJson: next },
  });
}
