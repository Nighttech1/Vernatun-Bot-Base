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
      reason: "not_found" | "http_error" | "parse_error" | "network_error" | "access_denied";
      detail?: string;
    };

function trimField(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Разбор JSON от Apps Script: `{ found, event: { topic, date, time, place, note? } }`. */
export function parseSheetAnnouncementResponse(data: unknown): SheetAnnouncementEvent | null {
  if (data == null || typeof data !== "object") return null;
  const root = data as { found?: unknown; event?: unknown };
  if (!root.found) return null;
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
  return err instanceof Error ? err.message : String(err);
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

async function fetchAnnouncementFromSheetOnce(url: string): Promise<FetchAnnouncementSheetResult> {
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

    const event = parseSheetAnnouncementResponse(parsed);
    if (!event) {
      return { ok: false, reason: "not_found" };
    }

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

  for (let attempt = 1; attempt <= FETCH_MAX_ATTEMPTS; attempt++) {
    console.log(`[announceSheet] GET attempt ${attempt}/${FETCH_MAX_ATTEMPTS} url=${url}`);
    last = await fetchAnnouncementFromSheetOnce(url);
    if (last.ok) {
      if (attempt > 1) {
        console.log(`[announceSheet] OK on attempt ${attempt}`);
      }
      return last;
    }
    if (!shouldRetrySheetFetch(last) || attempt >= FETCH_MAX_ATTEMPTS) {
      console.warn(
        `[announceSheet] fail attempt ${attempt}/${FETCH_MAX_ATTEMPTS}: ${last.reason} ${last.detail ?? ""}`,
      );
      return last;
    }
    console.warn(
      `[announceSheet] retryable fail attempt ${attempt}: ${last.detail ?? last.reason}; wait ${RETRY_DELAY_MS}ms`,
    );
    await sleep(RETRY_DELAY_MS);
  }

  return last;
}
