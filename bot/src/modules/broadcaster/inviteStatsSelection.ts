import type { BroadcastResponseRow } from "./broadcastStatsCsv.js";

/** Окно «это ещё та же встреча»: вчерашний полный список не должен пропадать сегодня. */
export const INVITE_STATS_SAME_MEETING_WINDOW_MS = 72 * 60 * 60 * 1000;

export type InviteStatsHistoryHint = {
  broadcastId: string;
  sentAt: string;
  meetingDateYmd: string | null;
  audienceMode: "all" | "creator_only" | null;
  requiresPayment: boolean;
};

export type InviteStatsActivity = {
  broadcastId: string;
  answerCount: number;
  newestResponseAt: string;
};

export type InviteStatsSelection = {
  broadcastIds: string[];
  note: string | null;
  requiresPayment: boolean;
  meetingDateYmd: string | null;
};

function parseTime(iso: string): number | null {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

function isTestId(id: string, history: InviteStatsHistoryHint[]): boolean {
  return history.some((h) => h.broadcastId === id && h.audienceMode === "creator_only");
}

/** Склеить повторные ответы одного человека: берём самый свежий. Оплата «приду» не слетает. */
export function mergeInviteStatsResponses(rows: BroadcastResponseRow[]): BroadcastResponseRow[] {
  const byUser = new Map<number, BroadcastResponseRow>();
  for (const row of rows) {
    const prev = byUser.get(row.userId);
    if (!prev) {
      byUser.set(row.userId, row);
      continue;
    }
    const prevT = parseTime(prev.respondedAt);
    const nextT = parseTime(row.respondedAt);
    const nextIsNewer = nextT != null && (prevT == null || nextT >= prevT);
    const chosen = nextIsNewer ? row : prev;
    const other = nextIsNewer ? prev : row;
    const paymentConfirmed =
      chosen.response === "yes" && (chosen.paymentConfirmed || other.paymentConfirmed);
    byUser.set(row.userId, { ...chosen, paymentConfirmed });
  }
  return [...byUser.values()];
}

function historyFor(
  id: string,
  history: InviteStatsHistoryHint[],
): InviteStatsHistoryHint | null {
  return history.find((h) => h.broadcastId === id) ?? null;
}

function withinWindow(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return false;
  return Math.abs(a - b) <= INVITE_STATS_SAME_MEETING_WINDOW_MS;
}

/**
 * Какие рассылки показать в «Статистике приглашённых».
 * Одна свежая тестовая или повторная отправка больше не прячет полный вчерашний список.
 */
export function selectInviteStatsBroadcasts(opts: {
  latestId: string | null;
  history: InviteStatsHistoryHint[];
  activity: InviteStatsActivity[];
}): InviteStatsSelection {
  const realHistory = opts.history.filter((h) => h.audienceMode !== "creator_only");
  const answered = opts.activity.filter(
    (a) => a.answerCount > 0 && !isTestId(a.broadcastId, opts.history),
  );
  const latestHint = opts.latestId ? historyFor(opts.latestId, opts.history) : null;
  const latestIsTest = opts.latestId ? isTestId(opts.latestId, opts.history) : false;

  const newestRealDate = [...realHistory]
    .sort((a, b) => (parseTime(b.sentAt) ?? 0) - (parseTime(a.sentAt) ?? 0))
    .find((h) => h.meetingDateYmd)?.meetingDateYmd ?? null;
  const meetingDate =
    !latestIsTest && latestHint?.meetingDateYmd ? latestHint.meetingDateYmd : newestRealDate;

  let ids: string[] = [];
  let note: string | null = null;

  if (meetingDate) {
    ids = realHistory.filter((h) => h.meetingDateYmd === meetingDate).map((h) => h.broadcastId);
    const anchors = realHistory
      .filter((h) => h.meetingDateYmd === meetingDate)
      .map((h) => parseTime(h.sentAt))
      .filter((t): t is number => t != null);
    for (const row of answered) {
      if (ids.includes(row.broadcastId)) continue;
      const t = parseTime(row.newestResponseAt);
      if (anchors.some((anchor) => withinWindow(t, anchor))) ids.push(row.broadcastId);
    }
    const answerTotal = ids.reduce(
      (n, id) => n + (opts.activity.find((a) => a.broadcastId === id)?.answerCount ?? 0),
      0,
    );
    if (answerTotal === 0 && answered.length > 0) {
      ids = [];
    } else if (ids.length > 1) {
      note = "Собраны ответы со всех рассылок этой встречи — вчерашние имена больше не пропадают.";
    }
  }

  if (!ids.length) {
    const ranked = [...answered].sort((a, b) => {
      const tb = parseTime(b.newestResponseAt) ?? 0;
      const ta = parseTime(a.newestResponseAt) ?? 0;
      return tb - ta;
    });
    const anchor = ranked[0];
    if (anchor) {
      const anchorT = parseTime(anchor.newestResponseAt);
      ids = answered
        .filter((row) => withinWindow(parseTime(row.newestResponseAt), anchorT))
        .map((row) => row.broadcastId);
      if (
        opts.latestId &&
        !latestIsTest &&
        !ids.includes(opts.latestId) &&
        (opts.activity.find((a) => a.broadcastId === opts.latestId)?.answerCount ?? 0) === 0
      ) {
        note =
          "Новая рассылка ещё без ответов — показываю полный список предыдущих ответов, чтобы он не потерялся.";
      } else if (ids.length > 1) {
        note = "Собраны ответы с нескольких рассылок подряд, чтобы список был полным.";
      }
    } else if (opts.latestId && !latestIsTest) {
      ids = [opts.latestId];
    } else if (opts.latestId) {
      ids = [opts.latestId];
    }
  }

  const selectedHistory = ids
    .map((id) => historyFor(id, opts.history))
    .filter((h): h is InviteStatsHistoryHint => h != null);
  const requiresPayment =
    selectedHistory.some((h) => h.requiresPayment) ||
    (!latestIsTest && latestHint?.requiresPayment === true && opts.latestId != null && ids.includes(opts.latestId));

  const dateFromHistory =
    selectedHistory.find((h) => h.meetingDateYmd)?.meetingDateYmd ??
    (!latestIsTest ? latestHint?.meetingDateYmd ?? null : null);

  return {
    broadcastIds: ids,
    note,
    requiresPayment,
    meetingDateYmd: meetingDate && ids.length ? meetingDate : dateFromHistory,
  };
}

export function summarizeInviteStatsActivity(
  rows: BroadcastResponseRow[],
): InviteStatsActivity[] {
  const byId = new Map<string, InviteStatsActivity>();
  for (const row of rows) {
    const cur = byId.get(row.broadcastId) ?? {
      broadcastId: row.broadcastId,
      answerCount: 0,
      newestResponseAt: "",
    };
    cur.answerCount += 1;
    const prevT = parseTime(cur.newestResponseAt);
    const nextT = parseTime(row.respondedAt);
    if (nextT != null && (prevT == null || nextT >= prevT)) {
      cur.newestResponseAt = row.respondedAt;
    }
    byId.set(row.broadcastId, cur);
  }
  return [...byId.values()];
}
