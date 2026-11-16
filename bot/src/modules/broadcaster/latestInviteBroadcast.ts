import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const defaultPath = path.join(botRootDir, "data", "latest_invite_broadcast.json");

function resolvePath(): string {
  const o = process.env.BROADCASTER_LATEST_BROADCAST?.trim();
  return o || defaultPath;
}

function resolveHistoryPath(): string {
  const o = process.env.BROADCASTER_BROADCAST_HISTORY?.trim();
  if (o) return o;
  return path.join(path.dirname(resolvePath()), "invite_broadcast_history.json");
}

type LatestRecord = {
  sourceFingerprint?: string;
  broadcastId: string;
  sentAt: string;
  deliveredCount?: number;
  /** YYYY-MM-DD — день встречи из текста анонса рассылки. */
  meetingDateYmd?: string | null;
  /** Рассылка с платой за вход. */
  requiresPayment?: boolean;
  /** all — семье; creator_only — тест, не подменяет статистику. */
  audienceMode?: "all" | "creator_only";
};

export type InviteBroadcastHistoryItem = {
  broadcastId: string;
  sentAt: string;
  deliveredCount: number | null;
  meetingDateYmd: string | null;
  requiresPayment: boolean;
  audienceMode: "all" | "creator_only" | null;
  recipientUserIds: number[];
};

async function readRecord(): Promise<LatestRecord | null> {
  try {
    const raw = await fs.readFile(resolvePath(), "utf8");
    const parsed = JSON.parse(raw) as LatestRecord;
    if (parsed?.broadcastId?.trim()) return parsed;
  } catch {
    /* нет файла */
  }
  return null;
}

function normalizeHistoryItem(raw: unknown): InviteBroadcastHistoryItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as LatestRecord & { recipientUserIds?: unknown };
  const broadcastId = typeof row.broadcastId === "string" ? row.broadcastId.trim() : "";
  if (!broadcastId) return null;
  const meetingDateYmd =
    typeof row.meetingDateYmd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.meetingDateYmd)
      ? row.meetingDateYmd
      : null;
  const recipientUserIds = Array.isArray(row.recipientUserIds)
    ? row.recipientUserIds.filter((id): id is number => typeof id === "number" && id > 0)
    : [];
  return {
    broadcastId,
    sentAt: typeof row.sentAt === "string" ? row.sentAt : "",
    deliveredCount:
      typeof row.deliveredCount === "number" && row.deliveredCount >= 0 ? row.deliveredCount : null,
    meetingDateYmd,
    requiresPayment: row.requiresPayment === true,
    audienceMode: row.audienceMode === "all" || row.audienceMode === "creator_only" ? row.audienceMode : null,
    recipientUserIds,
  };
}

export async function listInviteBroadcastHistory(): Promise<InviteBroadcastHistoryItem[]> {
  try {
    const raw = await fs.readFile(resolveHistoryPath(), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(normalizeHistoryItem)
      .filter((item): item is InviteBroadcastHistoryItem => item != null);
  } catch {
    return [];
  }
}

async function appendInviteBroadcastHistory(item: InviteBroadcastHistoryItem): Promise<void> {
  const prev = await listInviteBroadcastHistory();
  const withoutSame = prev.filter((row) => row.broadcastId !== item.broadcastId);
  const next = [...withoutSame, item].slice(-40);
  const p = resolveHistoryPath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(p, JSON.stringify(next, null, 2), "utf8");
}

export async function setLatestInviteBroadcastId(
  broadcastId: string,
  opts?: {
    deliveredCount?: number;
    meetingDateYmd?: string | null;
    requiresPayment?: boolean;
    audienceMode?: "all" | "creator_only";
    recipientUserIds?: number[];
    sourceFingerprint?: string;
  },
): Promise<void> {
  const p = resolvePath();
  await fs.mkdir(path.dirname(p), { recursive: true });
  const sentAt = new Date().toISOString();
  const meetingDateYmd =
    opts?.meetingDateYmd != null && /^\d{4}-\d{2}-\d{2}$/.test(opts.meetingDateYmd)
      ? opts.meetingDateYmd
      : null;
  const recipientUserIds = (opts?.recipientUserIds ?? []).filter((id) => id > 0);
  const historyItem: InviteBroadcastHistoryItem = {
    broadcastId,
    sentAt,
    deliveredCount: opts?.deliveredCount ?? null,
    meetingDateYmd,
    requiresPayment: opts?.requiresPayment === true,
    audienceMode: opts?.audienceMode ?? null,
    recipientUserIds,
  };
  await appendInviteBroadcastHistory(historyItem);

  /**
   * Тест «только создателю» не должен стирать указатель на настоящую рассылку семье —
   * иначе кнопка статистики на следующий день показывает пустой/другой список.
   */
  if (opts?.audienceMode === "creator_only") {
    const existing = await readRecord();
    if (existing?.broadcastId?.trim() && existing.audienceMode !== "creator_only") {
      return;
    }
  }

  const record: LatestRecord = {
    broadcastId,
    sentAt,
    ...(opts?.deliveredCount != null ? { deliveredCount: opts.deliveredCount } : {}),
    ...(meetingDateYmd ? { meetingDateYmd } : {}),
    ...(opts?.requiresPayment === true ? { requiresPayment: true } : {}),
    ...(opts?.audienceMode ? { audienceMode: opts.audienceMode } : {}),
    ...(typeof opts?.sourceFingerprint === "string" && /^[a-f0-9]{64}$/.test(opts.sourceFingerprint) ? { sourceFingerprint: opts.sourceFingerprint } : {}),
  };
  await fs.writeFile(p, JSON.stringify(record, null, 2), "utf8");
}

export async function getLatestInviteBroadcastId(): Promise<string | null> {
  const rec = await readRecord();
  return rec?.broadcastId ?? null;
}

export async function getLatestInviteBroadcastMeta(): Promise<{
  sourceFingerprint: string | null;
  broadcastId: string;
  sentAt: string;
  deliveredCount: number | null;
  meetingDateYmd: string | null;
  requiresPayment: boolean;
  audienceMode: "all" | "creator_only" | null;
} | null> {
  const rec = await readRecord();
  if (!rec?.broadcastId?.trim()) return null;
  const delivered =
    typeof rec.deliveredCount === "number" && rec.deliveredCount >= 0 ? rec.deliveredCount : null;
  const meetingDateYmd =
    typeof rec.meetingDateYmd === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rec.meetingDateYmd)
      ? rec.meetingDateYmd
      : null;
  return {
    sourceFingerprint: typeof rec.sourceFingerprint === "string" && /^[a-f0-9]{64}$/.test(rec.sourceFingerprint) ? rec.sourceFingerprint : null,
    broadcastId: rec.broadcastId,
    sentAt: typeof rec.sentAt === "string" ? rec.sentAt : "",
    deliveredCount: delivered,
    meetingDateYmd,
    requiresPayment: rec.requiresPayment === true,
    audienceMode: rec.audienceMode === "all" || rec.audienceMode === "creator_only" ? rec.audienceMode : null,
  };
}
