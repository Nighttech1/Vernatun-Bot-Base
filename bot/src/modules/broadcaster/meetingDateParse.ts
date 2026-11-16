const MONTH_PREFIX: Array<{ re: RegExp; month: number }> = [
  { re: /^январ/i, month: 1 },
  { re: /^феврал/i, month: 2 },
  { re: /^март/i, month: 3 },
  { re: /^апрел/i, month: 4 },
  { re: /^ма[йя]/i, month: 5 },
  { re: /^июн/i, month: 6 },
  { re: /^июл/i, month: 7 },
  { re: /^август/i, month: 8 },
  { re: /^сентябр/i, month: 9 },
  { re: /^октябр/i, month: 10 },
  { re: /^ноябр/i, month: 11 },
  { re: /^декабр/i, month: 12 },
];

const DATE_RE =
  /(?:^|[\s,;])(\d{1,2})\s+(январ[ья]?|феврал[ья]?|март[а]?|апрел[ья]?|ма[йя]|июн[ья]?|июл[ья]?|август[а]?|сентябр[ья]?|октябр[ья]?|ноябр[ья]?|декабр[ья]?)(?:\s+(\d{4}))?(?=[\s,.:;]|$)/gi;

function monthFromToken(token: string): number | null {
  const t = token.trim().toLowerCase();
  for (const { re, month } of MONTH_PREFIX) {
    if (re.test(t)) return month;
  }
  return null;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function ymd(day: number, month: number, year: number): string {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** Календарный день «сегодня» в Europe/Moscow (YYYY-MM-DD). */
export function todayYmdMoscow(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow" }).format(now);
}

/**
 * Дата встречи из текста анонса → YYYY-MM-DD или null.
 * Примеры: «13 июня 2026», «суббота 13 июня 16:00».
 */
export function parseMeetingDateYmd(text: string, ref = new Date()): string | null {
  const t = text.trim();
  if (!t) return null;

  let last: string | null = null;
  let lastIndex = -1;
  for (const m of t.matchAll(DATE_RE)) {
    const day = parseInt(m[1] ?? "", 10);
    const month = monthFromToken(m[2] ?? "");
    if (!Number.isFinite(day) || day < 1 || day > 31 || month == null) continue;

    let year = m[3] ? parseInt(m[3], 10) : new Date(ref).getFullYear();
    if (!Number.isFinite(year)) year = ref.getFullYear();

    let candidate = ymd(day, month, year);
    if (!m[3]) {
      const refYmd = todayYmdMoscow(ref);
      if (candidate < refYmd) {
        candidate = ymd(day, month, year + 1);
      }
    }
    last = candidate;
    lastIndex = m.index ?? 0;
  }
  // Google Sheets provides an explicit year, commonly DD.MM.YY. Match only a
  // standalone dotted date and reject calendar overflow instead of normalizing it.
  const numeric = /(?:^|[\s,;:])(\d{1,2})\.(\d{1,2})\.(\d{2}(?:\d{2})?)(?=$|[\s,;.!?])/g;
  for (const match of t.matchAll(numeric)) {
    const day = Number(match[1]), month = Number(match[2]);
    const year = match[3]!.length === 2 ? 2000 + Number(match[3]) : Number(match[3]);
    if (year < 2000 || year > 2199 || month < 1 || month > 12 || day < 1 || day > 31) continue;
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) continue;
    if ((match.index ?? 0) >= lastIndex) { last = ymd(day, month, year); lastIndex = match.index ?? 0; }
  }
  return last;
}

/** Отправлять догоняющий анонс только если день встречи ещё не наступил (строго раньше). */
export function isBeforeMeetingDay(meetingYmd: string, now = new Date()): boolean {
  const today = todayYmdMoscow(now);
  return today < meetingYmd;
}
