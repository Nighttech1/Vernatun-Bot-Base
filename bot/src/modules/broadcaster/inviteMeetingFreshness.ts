import { todayYmdMoscow } from "./meetingDateParse.js";

export type InviteMeetingFreshness =
  | { ok: true; meetingDateYmd: string }
  | { ok: false; reason: "missing" | "invalid" | "ambiguous" | "past" };

const monthNumbers: Record<string, number> = {
  январь: 1, января: 1, февраль: 2, февраля: 2, март: 3, марта: 3,
  апрель: 4, апреля: 4, май: 5, мая: 5, июнь: 6, июня: 6,
  июль: 7, июля: 7, август: 8, августа: 8, сентябрь: 9, сентября: 9,
  октябрь: 10, октября: 10, ноябрь: 11, ноября: 11, декабрь: 12, декабря: 12,
};

/** Campaigns never infer a year or silently roll an archived date into next year. */
export function checkInviteMeetingFreshness(text: string, now = new Date()): InviteMeetingFreshness {
  const dates = new Set<string>();
  let invalid = false;
  const add = (day: number, month: number, year: number) => {
    const date = new Date(Date.UTC(year, month - 1, day));
    if (year < 2000 || year > 2199 || date.getUTCFullYear() !== year ||
        date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
      invalid = true;
      return;
    }
    dates.add(`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
  };
  for (const match of text.matchAll(/(?<![\p{L}\p{N}])(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})(?![\p{L}\p{N}])/gu)) {
    add(Number(match[1]), Number(match[2]), match[3]!.length === 2 ? 2000 + Number(match[3]) : Number(match[3]));
  }
  const months = Object.keys(monthNumbers).join("|");
  const words = new RegExp(`(?<![\\p{L}\\p{N}])(\\d{1,2})\\s+(${months})(?!\\p{L})(?:\\s+(\\d{4})(?!\\d))?`, "giu");
  for (const match of text.matchAll(words)) {
    if (!match[3]) { invalid = true; continue; }
    add(Number(match[1]), monthNumbers[match[2]!.toLowerCase()]!, Number(match[3]));
  }
  if (invalid) return { ok: false, reason: "invalid" };
  if (dates.size === 0) return { ok: false, reason: "missing" };
  if (dates.size !== 1) return { ok: false, reason: "ambiguous" };
  const meetingDateYmd = [...dates][0]!;
  if (meetingDateYmd < todayYmdMoscow(now)) return { ok: false, reason: "past" };
  return { ok: true, meetingDateYmd };
}

export function inviteMeetingFreshnessMessage(reason: Extract<InviteMeetingFreshness, { ok: false }>["reason"]): string {
  return reason === "past"
    ? "Этот анонс относится к прошедшей встрече. Подготовьте актуальный анонс и откройте новое превью рассылки. Ничего не отправлено."
    : "В анонсе нужна одна точная дата встречи с годом, например 14.11.2026. Проверьте дату и откройте новое превью рассылки. Ничего не отправлено.";
}
