/** Публичный Web App Google Таблицы с активной встречей (статус в таблице). */
export const DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL =
  "https://script.google.com/macros/s/AKfycbyiM_x1AFHf2DLiMTl3On-XvIm0xUwgpwmZVUhyIWfPdp0aJ4qiJX07DDeC4makVESA/exec";

/** Одна попытка: Apps Script cold start часто дольше 15 с. */
export const FETCH_TIMEOUT_MS = 45_000;

/** Сколько раз пробовать GET при abort / сети (включая первую). */
export const FETCH_MAX_ATTEMPTS = 3;

const RETRY_DELAY_MS = 1_500;

const FETCH_HEADERS = {
  Accept: "application/json, text/plain, */*",
  "User-Agent": "VernatunClubBot/1.0 (+https://t.me)",
};

export type SheetAnnouncementEvent = {
  topic: string;
  date: string;
  time: string;
  place: string;
  note?: string;
};

export type FetchAnnouncementSheetResult =
  | { ok: true; event: SheetAnnouncementEvent; brief: string }
  | {
      ok: false;
      reason: "not_found" | "missing_fields" | "stale_event" | "http_error" | "parse_error" | "network_error" | "access_denied";
      detail?: string;
      missingFields?: Array<"topic" | "date" | "time" | "place">;
    };

function trimField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Fail closed if a cached Sheets response selects a meeting that has already started in Moscow. */
export function evaluateSheetAnnouncementTime(event: SheetAnnouncementEvent, now: Date): "future" | "stale" | "unknown" {
  const iso = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(event.date);
  const local = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|20\d{2})$/.exec(event.date);
  const time = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(event.time);
  if ((!iso && !local) || !time || !Number.isFinite(now.getTime())) return "unknown";
  const year = iso ? Number(iso[1]) : Number(local![3]!.length === 2 ? "20" + local![3] : local![3]);
  const month = Number(iso ? iso[2] : local![2]), day = Number(iso ? iso[3] : local![1]);
  const hour = Number(time[1]), minute = Number(time[2]), second = Number(time[3] ?? 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return "unknown";
  const calendar = new Date(Date.UTC(year, month - 1, day));
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return "unknown";
  const startsAt = Date.UTC(year, month - 1, day, hour - 3, minute, second); // Europe/Moscow (UTC+03).
  return startsAt <= now.getTime() ? "stale" : "future";
}

/** Read-only fallback: select the earliest actual future row; never skip missing venue. */
export function selectFutureSheetAnnouncement(rows: Array<SheetAnnouncementEvent & { rowNumber: number }>, now: Date): FetchAnnouncementSheetResult {
  const candidates = rows.filter(row => row.topic.trim() && evaluateSheetAnnouncementTime(row, now) === "future");
  const stamp = (row: SheetAnnouncementEvent) => {
    const date = row.date.includes("-") ? row.date : row.date.split(".").reverse().map((v, i) => i === 0 && v.length === 2 ? "20" + v : v.padStart(2, "0")).join("-");
    const time = row.time.split(":").map(value => value.padStart(2, "0"));
    if (time.length === 2) time.push("00");
    return Date.parse(`${date}T${time.join(":")}+03:00`);
  };
  candidates.sort((a, b) => stamp(a) - stamp(b) || a.rowNumber - b.rowNumber);
  const row = candidates[0];
  if (!row) return { ok: false, reason: "not_found", detail: "В таблице нет будущих встреч с темой и корректной датой и временем." };
  if (!row.place.trim()) return { ok: false, reason: "missing_fields", missingFields: ["place"], detail: `У ближайшей встречи (${row.date} в ${row.time}) не заполнено «Место». Заполните его в Google Таблице и нажмите «Анонс» снова. Генерация и публикация не запускались.` };
  const event: SheetAnnouncementEvent = { topic: row.topic.trim(), date: row.date.trim(), time: row.time.trim(), place: row.place.trim(), ...(row.note ? {note: row.note} : {}) };
  return { ok: true, event, brief: sheetEventToAnnounceBrief(event) };
}

/** Разбор JSON от Apps Script: `{ found, event: { topic, date, time, place, note? } }`. */
export function parseSheetAnnouncementResponse(data: unknown): SheetAnnouncementEvent | null {
  if (data == null || typeof data !== "object") return null;
  const root = data as { found?: unknown; event?: unknown };
  if (root.found !== true) return null;
  if (root.event == null || typeof root.event !== "object") return null;

  const event = root.event as Record<string, unknown>;
  const topic = trimField(event.topic);
  const date = trimField(event.date);
  const time = trimField(event.time);
  const place = trimField(event.place);
  if (!topic || !date || !time || !place) return null;

  const note = typeof event.note === "string" ? event.note : "";
  return note ? { topic, date, time, place, note } : { topic, date, time, place };
}

/** Примечание из brief (Google Таблица или ручной ввод «Примечание: …»). */
export function extractSheetNoteFromBrief(brief: string): string | null {
  // A newline (generated brief) or one space (legacy manual brief) is syntax,
  // everything following it belongs to the original cell, including whitespace.
  const m = brief.match(/(?:^|\n)Примечание:(?:\r?\n| )?([\s\S]*)$/i);
  const raw = m?.[1];
  return raw ? raw : null;
}

/** Убирает блок «Примечание: …» — текст добавляется в post_text дословно после LLM. */
export function stripSheetNoteFromBrief(brief: string): string {
  return brief.replace(/(?:^|\n)Примечание:[\s\S]*$/i, "").trim();
}

/** Краткий brief для LLM-пайплайна анонса (как если бы админ набрал текст вручную). */
export function sheetEventToAnnounceBrief(event: SheetAnnouncementEvent): string {
  const lines = [
    `Тема: ${event.topic}`,
    `Дата: ${event.date}`,
    `Время: ${event.time}`,
    `Место: ${event.place}`,
  ];
  if (event.note) lines.push(`Примечание:\n${event.note}`);
  return lines.join("\n");
}

export function formatSheetEventPreviewPlain(event: SheetAnnouncementEvent): string {
  const lines = [
    `▫️ Тема: ${event.topic}`,
    `▫️ Дата и время: ${event.date} в ${event.time}`,
    `▫️ Место: ${event.place}`,
  ];
  if (event.note) lines.push(`💡 ${event.note}`);
  return lines.join("\n");
}

function looksLikeGoogleAccessDenied(html: string): boolean {
  const t = html.trimStart().slice(0, 400).toLowerCase();
  return (
    t.startsWith("<!doctype html") &&
    (html.includes("Нет доступа") ||
      html.includes("You need access") ||
      html.includes("Доступ закрыт") ||
      html.includes("Access denied"))
  );
}

/** Abort / timeout от AbortController или undici. */
export function isAbortOrTimeoutError(err: unknown): boolean {
  if (err == null) return false;
  if (typeof err === "object") {
    const name = "name" in err && typeof (err as { name: unknown }).name === "string"
      ? (err as { name: string }).name
      : "";
    if (name === "AbortError" || name === "TimeoutError") return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /aborted|timeout/i.test(msg);
}

/** Понятный русский detail вместо «This operation was aborted». */
export function formatSheetFetchNetworkDetail(err: unknown, timeoutMs: number = FETCH_TIMEOUT_MS): string {
  if (isAbortOrTimeoutError(err)) {
    const sec = Math.round(timeoutMs / 1000);
    return (
      `Таблица не ответила за ${sec} с (холодный старт Google Apps Script). ` +
      `Нажмите «Анонс» ещё раз через несколько секунд.`
    );
  }
  return "Не удалось прочитать таблицу из-за ошибки сети. Попробуйте позже.";
}

export function shouldRetrySheetFetch(result: FetchAnnouncementSheetResult): boolean {
  if (result.ok) return false;
  if (result.reason === "network_error") return true;
  // Google Apps Script иногда отдаёт 404/5xx на редиректе echo — повтор часто помогает.
  if (result.reason === "http_error") {
    const m = /HTTP\s+(\d+)/i.exec(result.detail ?? "");
    const code = m ? parseInt(m[1]!, 10) : 0;
    return code === 404 || code === 408 || code === 429 || code >= 500;
  }
  return false;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchAnnouncementFromSheetOnce(url: string, now: () => Date): Promise<FetchAnnouncementSheetResult> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: FETCH_HEADERS,
      signal: ac.signal,
      redirect: "follow",
    });
    const body = await res.text();

    if (!res.ok) {
      if (res.status === 403 || looksLikeGoogleAccessDenied(body)) {
        return {
          ok: false,
          reason: "access_denied",
          detail:
            "Google Apps Script вернул «нет доступа». Переопубликуйте веб-приложение: «Исполнять от моего имени» и «Доступ: все».",
        };
      }
      const detail =
        res.status === 404
          ? "HTTP 404 — Google временно не отдал таблицу (или веб-приложение Apps Script нужно переопубликовать). Попробуйте ещё раз через минуту."
          : `HTTP ${res.status}`;
      return {
        ok: false,
        reason: "http_error",
        detail,
      };
    }

    if (looksLikeGoogleAccessDenied(body)) {
      return {
        ok: false,
        reason: "access_denied",
        detail:
          "Google Apps Script вернул HTML вместо JSON. Переопубликуйте веб-приложение с доступом «Все пользователи».",
      };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return {
        ok: false,
        reason: "parse_error",
        detail: "Ответ не JSON — проверьте деплой Apps Script и doGet()",
      };
    }

    // Missing venue must not hide an expired cached row from the read-only fallback.
    const rawEvent = parsed && typeof parsed === "object" && (parsed as {found?: unknown}).found === true ? (parsed as {event?: unknown}).event : null;
    if (rawEvent && typeof rawEvent === "object" && !Array.isArray(rawEvent)) {
      const raw = rawEvent as Record<string, unknown>;
      const temporal = {topic: trimField(raw.topic), date: trimField(raw.date), time: trimField(raw.time), place: trimField(raw.place)};
      if (evaluateSheetAnnouncementTime(temporal, now()) === "stale") return {ok: false, reason: "stale_event", detail: "Google вернул уже прошедшую встречу. Анонс не создан; прошлую тему не использую."};
    }
    const event = parseSheetAnnouncementResponse(parsed);
    if (!event) {
      if (parsed && typeof parsed === "object" && (parsed as { found?: unknown }).found === false) return { ok: false, reason: "not_found" };
      const raw = parsed && typeof parsed === "object" ? parsed as { found?: unknown; event?: unknown } : null;
      if (raw?.found === true && raw.event && typeof raw.event === "object" && !Array.isArray(raw.event)) {
        const required = ["topic", "date", "time", "place"] as const;
        const fields = raw.event as Record<string, unknown>;
        const missingFields = required.filter(field => !trimField(fields[field]));
        if (missingFields.length) {
          const labels = { topic: "Тема", date: "Дата", time: "Время", place: "Место" };
          const date = trimField(fields.date);
          return { ok: false, reason: "missing_fields", missingFields,
            detail: `В активной встрече${date && date.length <= 40 ? ` (${date})` : ""} не заполнены поля: ${missingFields.map(field => `«${labels[field]}»`).join(", ")}. Заполните их в Google Таблице и нажмите «Анонс» снова. Генерация и публикация не запускались.` };
        }
      }
      return { ok: false, reason: "parse_error", detail: "Ответ таблицы не содержит корректной активной встречи." };
    }

    const freshness = evaluateSheetAnnouncementTime(event, now());
    if (freshness === "stale") return { ok: false, reason: "stale_event", detail: "Google вернул уже прошедшую встречу: вероятно, статус в таблице ещё не пересчитался. Обновите пересчёт Google Таблицы и попробуйте снова. Анонс не создан; прошлую тему не использую." };
    if (freshness === "unknown") return { ok: false, reason: "parse_error", detail: "Не удалось проверить дату и время встречи. Укажите дату ДД.ММ.ГГ или ГГГГ-ММ-ДД и время ЧЧ:ММ; анонс не создан." };
    return { ok: true, event, brief: sheetEventToAnnounceBrief(event) };
  } catch (e) {
    return {
      ok: false,
      reason: "network_error",
      detail: formatSheetFetchNetworkDetail(e, FETCH_TIMEOUT_MS),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchAnnouncementFromSheet(
  webAppUrl: string,
  options: { maxAttempts?: number; now?: () => Date; readContext?: () => Promise<Array<SheetAnnouncementEvent & { rowNumber: number }>> } = {},
): Promise<FetchAnnouncementSheetResult> {
  const url = webAppUrl.trim();
  if (!url) {
    return { ok: false, reason: "network_error", detail: "URL веб-приложения не задан" };
  }

  let last: FetchAnnouncementSheetResult = {
    ok: false,
    reason: "network_error",
    detail: "Нет попыток",
  };

  const maxAttempts = options.maxAttempts ?? FETCH_MAX_ATTEMPTS;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > FETCH_MAX_ATTEMPTS) throw new Error("maxAttempts must be an integer from 1 to 3");
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    console.log(`[announceSheet] GET attempt ${attempt}/${maxAttempts}`);
    last = await fetchAnnouncementFromSheetOnce(url, options.now ?? (() => new Date()));
    if (last.ok) {
      if (attempt > 1) {
        console.log(`[announceSheet] OK on attempt ${attempt}`);
      }
      return last;
    }
    if (last.reason === "stale_event" && options.readContext) {
      try {
        const rows = await options.readContext();
        const resolved = selectFutureSheetAnnouncement(rows, (options.now ?? (() => new Date()))());
        console.log(`[announceSheet] read_context fallback: ${resolved.ok ? "ready" : resolved.reason}`);
        return resolved;
      } catch {
        return { ok: false, reason: "stale_event", detail: "Таблица вернула прошедшую встречу, а безопасное чтение будущих строк не удалось. Попробуйте позже. Анонс не создан; прошлую тему не использую." };
      }
    }
    if (!shouldRetrySheetFetch(last) || attempt >= maxAttempts) {
      console.warn(
        `[announceSheet] fail attempt ${attempt}/${maxAttempts}: ${last.reason}`,
      );
      return last;
    }
    console.warn(
      `[announceSheet] retryable fail attempt ${attempt}: ${last.reason}; wait ${RETRY_DELAY_MS}ms`,
    );
    await sleep(RETRY_DELAY_MS);
  }

  return last;
}

