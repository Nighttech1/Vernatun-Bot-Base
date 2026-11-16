import type { BroadcastResponseRow } from "./broadcastStatsCsv.js";
import { listAllBroadcastResponseRows } from "./broadcastStatsCsv.js";
import {
  formatNoAttendeesListHtml,
  formatPaidAttendeesListHtml,
  formatYesAttendeesListHtml,
  formatYesPendingPaymentListHtml,
  type PollResponder,
} from "./invitePollStatsFormat.js";
import { getLatestInviteBroadcastMeta } from "./latestInviteBroadcast.js";
import type { CheckinUser } from "./usersCsv.js";

const MAX_MESSAGE = 3500;

function formatMeetingDateRu(ymd: string | null): string | null {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return null;
  const [y, m, d] = ymd.split("-");
  return `${d}.${m}.${y}`;
}

function toResponders(rows: BroadcastResponseRow[]): PollResponder[] {
  return rows.map((r) => ({ userId: r.userId, respondedAt: r.respondedAt }));
}

function splitLongBlock(block: string, max: number): string[] {
  if (block.length <= max) return [block];
  const lines = block.split("\n");
  const parts: string[] = [];
  let cur = "";
  for (const line of lines) {
    const next = cur ? `${cur}\n${line}` : line;
    if (next.length <= max) {
      cur = next;
      continue;
    }
    if (cur) parts.push(cur);
    if (line.length <= max) {
      cur = line;
      continue;
    }
    for (let i = 0; i < line.length; i += max) parts.push(line.slice(i, i + max));
    cur = "";
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Несколько сообщений, чтобы Telegram не обрезал хвост списка. */
export function packInviteStatsMessages(blocks: string[], max = MAX_MESSAGE): string[] {
  const out: string[] = [];
  let cur = "";
  const flush = (): void => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (const block of blocks) {
    for (const piece of splitLongBlock(block.trim(), max)) {
      if (!piece) continue;
      if (!cur) {
        cur = piece;
        continue;
      }
      const joined = `${cur}\n\n${piece}`;
      if (joined.length <= max) cur = joined;
      else {
        flush();
        cur = piece;
      }
    }
  }
  flush();
  if (out.length <= 1) return out.length ? out : ["Нет данных."];
  return out.map((part, i) =>
    i === 0 ? `${part}\n\n— часть 1 из ${out.length} —` : `— часть ${i + 1} из ${out.length} —\n\n${part}`,
  );
}

export async function buildInviteStatsMessages(opts: {
  title: string;
  familyHeader: string;
  usersById: Map<number, CheckinUser>;
  checkinsInDb?: number;
}): Promise<string[]> {
  const [latest, allRows] = await Promise.all([
    getLatestInviteBroadcastMeta(),
    listAllBroadcastResponseRows(),
  ]);

  if (!latest) {
    return [
      `${opts.title}:\n\n${opts.familyHeader}\n\n📨 <b>Последняя рассылка</b>\nПока не было — отправьте приглашение на встречу, чтобы появился опрос.`,
    ];
  }

  const rows = allRows.filter((r) => r.broadcastId === latest.broadcastId);
  const yesRows = rows.filter((r) => r.response === "yes");
  const noRows = rows.filter((r) => r.response === "no");
  const paidRows = yesRows.filter((r) => r.paymentConfirmed);
  const unpaidRows = yesRows.filter((r) => !r.paymentConfirmed);

  const audienceSize = latest.deliveredCount ?? opts.checkinsInDb ?? yesRows.length + noRows.length;
  const pendingCount = Math.max(0, audienceSize - yesRows.length - noRows.length);
  const yesPct = audienceSize > 0 ? ((yesRows.length / audienceSize) * 100).toFixed(1) : "—";
  const meetingLabel = formatMeetingDateRu(latest.meetingDateYmd);
  const paidMeeting =
    latest.requiresPayment || paidRows.length > 0 || unpaidRows.some((r) => r.paymentPromptSent);

  const header =
    `\n\n📨 <b>Последняя рассылка (опрос)</b>` +
    (meetingLabel ? ` · ${meetingLabel}` : "") +
    (paidMeeting ? " <i>· с оплатой</i>" : "") +
    "\n";

  const counts = paidMeeting
    ? `❌ Не придут: ${noRows.length}\n` +
      `⏳ Придут (ждут оплату): ${unpaidRows.length}\n` +
      `💳 Придут и оплатили: ${paidRows.length}\n` +
      `✅ Всего «приду»: ${yesRows.length}\n` +
      `⏳ Получили, ещё не ответили: ${pendingCount}\n` +
      `👥 Получили приглашение: ${audienceSize || "—"}\n` +
      `Доля «приду»: ${yesPct}%`
    : `✅ Придут: ${yesRows.length}\n` +
      `❌ Не придут: ${noRows.length}\n` +
      `⏳ Получили, ещё не ответили: ${pendingCount}\n` +
      `👥 Получили приглашение: ${audienceSize || "—"}\n` +
      `Доля «приду»: ${yesPct}%`;

  const listBlocks = paidMeeting
    ? [
        formatNoAttendeesListHtml(toResponders(noRows), opts.usersById).trim(),
        formatYesPendingPaymentListHtml(toResponders(unpaidRows), opts.usersById).trim(),
        formatPaidAttendeesListHtml(toResponders(paidRows), opts.usersById).trim(),
      ]
    : [
        formatYesAttendeesListHtml(toResponders(yesRows), opts.usersById).trim(),
        formatNoAttendeesListHtml(toResponders(noRows), opts.usersById).trim(),
      ];

  return packInviteStatsMessages([
    `${opts.title}:\n\n${opts.familyHeader}${header}${counts}`,
    ...listBlocks,
  ]);
}
