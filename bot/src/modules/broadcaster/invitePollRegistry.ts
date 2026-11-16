import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const defaultIndexPath = path.join(botRootDir, "data", "invite_poll_index.json");

function resolveIndexPath(): string {
  const o = process.env.BROADCASTER_POLL_INDEX?.trim();
  return o || defaultIndexPath;
}

export type PollInviteMeta = {
  broadcastId: string;
  userId: number;
  link: string;
  /** Встреча с платой за вход — после «приду» шлём реквизиты. */
  requiresPayment?: boolean;
};

type IndexFile = Record<string, PollInviteMeta>;

async function loadIndex(): Promise<IndexFile> {
  const p = resolveIndexPath();
  try {
    const raw = await fs.readFile(p, "utf8");
    const parsed = JSON.parse(raw) as IndexFile;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

async function saveIndex(index: IndexFile): Promise<void> {
  const p = resolveIndexPath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, JSON.stringify(index, null, 2), "utf8");
}

export async function registerInvitePoll(
  pollId: string,
  meta: PollInviteMeta,
): Promise<void> {
  const index = await loadIndex();
  index[pollId] = meta;
  await saveIndex(index);
}

export async function lookupInvitePoll(pollId: string): Promise<PollInviteMeta | null> {
  const index = await loadIndex();
  return index[pollId] ?? null;
}

/** Кому ушёл опрос этих рассылок — для списка «ещё не ответили». */
export async function listInvitePollRecipientIds(broadcastIds: string[]): Promise<number[]> {
  if (!broadcastIds.length) return [];
  const want = new Set(broadcastIds);
  const index = await loadIndex();
  const ids = new Set<number>();
  for (const meta of Object.values(index)) {
    if (!meta || !want.has(meta.broadcastId)) continue;
    if (typeof meta.userId === "number" && meta.userId > 0) ids.add(meta.userId);
  }
  return [...ids];
}
