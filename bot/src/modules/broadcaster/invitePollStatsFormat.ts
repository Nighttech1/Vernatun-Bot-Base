import { escapeHtml } from "../../telegram/format.js";
import type { CheckinUser } from "./usersCsv.js";
import { inviteMentionForCheckinUser } from "./usersCsv.js";

export type PollResponder = {
  userId: number;
  respondedAt: string;
};

/** Свежие ответы сверху; без даты — внизу. */
export function sortRespondersNewestFirst(rows: PollResponder[]): PollResponder[] {
  return [...rows].sort((a, b) => {
    const ta = Date.parse(a.respondedAt);
    const tb = Date.parse(b.respondedAt);
    const aOk = Number.isFinite(ta);
    const bOk = Number.isFinite(tb);
    if (aOk && bOk) return tb - ta;
    if (aOk && !bOk) return -1;
    if (!aOk && bOk) return 1;
    return b.userId - a.userId;
  });
}

function formatResponderLines(
  responders: PollResponder[],
  usersById: Map<number, CheckinUser>,
): string[] {
  const sorted = sortRespondersNewestFirst(responders);
  return sorted.map((r) => {
    const u = usersById.get(r.userId);
    if (!u) return `• id ${r.userId}`;
    return `• ${escapeHtml(inviteMentionForCheckinUser(u))}`;
  });
}

/** HTML-блок со списком ответивших «приду» (новые ответы сверху). */
export function formatYesAttendeesListHtml(
  responders: PollResponder[],
  usersById: Map<number, CheckinUser>,
): string {
  if (!responders.length) {
    return "\n\n👥 <b>Кто ответил «приду»:</b>\nПока никто.";
  }
  const lines = formatResponderLines(responders, usersById);
  return `\n\n👥 <b>Кто ответил «приду»</b> <i>(сверху — свежие ответы)</i>:\n${lines.join("\n")}`;
}

/** HTML-блок со списком ответивших «не приду» (новые ответы сверху). */
export function formatNoAttendeesListHtml(
  responders: PollResponder[],
  usersById: Map<number, CheckinUser>,
): string {
  if (!responders.length) {
    return "\n\n🚫 <b>Кто ответил «не приду»:</b>\nПока никто.";
  }
  const lines = formatResponderLines(responders, usersById);
  return `\n\n🚫 <b>Кто ответил «не приду»</b> <i>(сверху — свежие ответы)</i>:\n${lines.join("\n")}`;
}

/** «Приду», оплата ещё не отмечена (встречи с платой). */
export function formatYesPendingPaymentListHtml(
  responders: PollResponder[],
  usersById: Map<number, CheckinUser>,
): string {
  if (!responders.length) {
    return "\n\n⏳ <b>Кто придёт (ждут оплату):</b>\nПока никто.";
  }
  const lines = formatResponderLines(responders, usersById);
  return `\n\n⏳ <b>Кто придёт (ждут оплату)</b> <i>(сверху — свежие)</i>:\n${lines.join("\n")}`;
}

/** «Приду» + нажали «Готово!» (встречи с платой). */
export function formatPaidAttendeesListHtml(
  responders: PollResponder[],
  usersById: Map<number, CheckinUser>,
): string {
  if (!responders.length) {
    return "\n\n💳 <b>Кто придёт и уже оплатил:</b>\nПока никто.";
  }
  const lines = formatResponderLines(responders, usersById);
  return `\n\n💳 <b>Кто придёт и уже оплатил</b> <i>(сверху — свежие)</i>:\n${lines.join("\n")}`;
}

