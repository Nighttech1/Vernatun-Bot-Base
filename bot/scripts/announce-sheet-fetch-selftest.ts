import {
  extractSheetNoteFromBrief,
  selectFutureSheetAnnouncement,
  evaluateSheetAnnouncementTime,
  FETCH_TIMEOUT_MS,
  fetchAnnouncementFromSheet,
  formatSheetEventPreviewPlain,
  formatSheetFetchNetworkDetail,
  isAbortOrTimeoutError,
  parseSheetAnnouncementResponse,
  sheetEventToAnnounceBrief,
  shouldRetrySheetFetch,
  stripSheetNoteFromBrief,
} from "../src/modules/preflightPoster/fetchAnnouncementSheet.js";
import {
  appendMandatoryPostText,
  ensurePostTextMetaBlock,
  stripStandaloneSeparatorLines,
} from "../src/modules/preflightPoster/generateAnnounce.js";


function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const sampleEvent = {
  topic: "Разговорный клуб",
  date: "7 сентября",
  time: "16:00",
  place: "SunVolley, ул. Радио 23/9",
  note: "Возьмите с собой хорошее настроение",
};

const parsed = parseSheetAnnouncementResponse({ found: true, event: sampleEvent });
assert(parsed?.topic === sampleEvent.topic, "parse found event");
assert(parseSheetAnnouncementResponse({ found: false }) === null, "not found");
assert(parseSheetAnnouncementResponse({ found: true, event: { topic: "x" } }) === null, "incomplete event");

const brief = sheetEventToAnnounceBrief(sampleEvent);
assert(brief.includes("Тема: Разговорный клуб"), "brief has topic");
assert(brief.includes("Примечание:"), "brief has note");

const preview = formatSheetEventPreviewPlain(sampleEvent);
assert(preview.includes("💡"), "preview has note emoji");

const noteBrief = sheetEventToAnnounceBrief({
  ...sampleEvent,
  note: "Строка 1\nСтрока 2",
});
const extractedNote = extractSheetNoteFromBrief(noteBrief);
assert(extractedNote === "Строка 1\nСтрока 2", "extract multiline note");
assert(!stripSheetNoteFromBrief(noteBrief).includes("Примечание"), "strip note from brief");

let post = ensurePostTextMetaBlock(
  "Заголовок\n---\nТри предложения.\n---\n📍 Место: X\n📅 Дата и время: Y\n---",
  { location: "X", date: "Y", time: "20:00" },
);
post = stripStandaloneSeparatorLines(post);
post = appendMandatoryPostText(post, extractedNote!);
assert(post.endsWith("Строка 2"), "note appended at bottom of post_text");
assert(!/^[-—–−‒―]+$/m.test(post), "no trailing/standalone dash separators after strip");
assert(/📍\s*Место:\s*X/i.test(post), "place block retained after strip");

assert(FETCH_TIMEOUT_MS >= 45_000, "timeout must be at least 45s for Apps Script cold start");
assert(isAbortOrTimeoutError(new DOMException("This operation was aborted", "AbortError")), "AbortError detected");
assert(isAbortOrTimeoutError(new Error("This operation was aborted")), "aborted message detected");
assert(!isAbortOrTimeoutError(new Error("HTTP 500")), "non-abort not flagged");
const abortDetail = formatSheetFetchNetworkDetail(new Error("This operation was aborted"));
assert(!/This operation was aborted/i.test(abortDetail), "RU detail must not echo English abort");
assert(/не ответила/i.test(abortDetail), "RU detail mentions table timeout");
assert(
  shouldRetrySheetFetch({ ok: false, reason: "network_error", detail: abortDetail }),
  "network_error is retryable",
);
assert(
  !shouldRetrySheetFetch({ ok: false, reason: "not_found" }),
  "not_found is not retryable",
);
assert(
  !shouldRetrySheetFetch({ ok: false, reason: "access_denied", detail: "x" }),
  "access_denied is not retryable",
);
assert(
  shouldRetrySheetFetch({ ok: false, reason: "http_error", detail: "HTTP 404" }),
  "HTTP 404 is retryable for Apps Script flakes",
);
assert(
  shouldRetrySheetFetch({ ok: false, reason: "http_error", detail: "HTTP 502" }),
  "HTTP 502 is retryable",
);
assert(
  !shouldRetrySheetFetch({ ok: false, reason: "http_error", detail: "HTTP 400" }),
  "HTTP 400 is not retryable",
);

const fixedNow = new Date("2026-11-22T10:00:00Z");
const future = { topic: "Успех без выгорания", date: "2026-11-24", time: "20:00", place: "Зал", note: "  дословно\n" };
assert(evaluateSheetAnnouncementTime(future, new Date("2026-11-24T17:00:00Z")) === "stale", "exact Moscow boundary stale");
assert(evaluateSheetAnnouncementTime(future, new Date("2026-11-24T16:59:59Z")) === "future", "before boundary future");
const rows = [{...future, rowNumber: 8}, {...future, date: "2026-11-28", place: "", rowNumber: 9}];
const selected = selectFutureSheetAnnouncement(rows, fixedNow);
assert(selected.ok && selected.event.topic === future.topic && selected.event.note === future.note, "earliest future preserves actual topic and note");
const missing = selectFutureSheetAnnouncement(rows, new Date("2026-11-24T17:00:00Z"));
assert(!missing.ok && missing.reason === "missing_fields" && missing.missingFields?.includes("place") === true, "nearest missing place is not skipped");
if (process.argv.includes("--live")) {
  const {env} = await import("../src/env.js");
  const result = await fetchAnnouncementFromSheet(env.announceSheetWebAppUrl, {maxAttempts: 1});
  console.log("LIVE", result.ok ? { date: result.event.date, time: result.event.time, topic: result.event.topic, placeFilled: Boolean(result.event.place) } : {reason: result.reason});
  if (!result.ok) process.exitCode = 1;
} else {
  const original = globalThis.fetch;
  let gets = 0, contexts = 0;
  try {
    globalThis.fetch = (async () => { gets++; return new Response(JSON.stringify({found:true,event:future})); }) as typeof fetch;
    const ready = await fetchAnnouncementFromSheet("https://example.invalid/private", {maxAttempts:1,now:()=>fixedNow,readContext:async()=>{contexts++;return rows;}});
    assert(ready.ok && gets === 1 && contexts === 0, "fresh GET uses no context request");
    const late = await fetchAnnouncementFromSheet("https://example.invalid/private", {maxAttempts:1,now:()=>new Date("2026-11-24T17:00:00Z"),readContext:async()=>{contexts++;return rows;}});
    assert(!late.ok && late.reason === "missing_fields" && contexts === 1, "stale GET reads real future rows once");
    const failed = await fetchAnnouncementFromSheet("https://example.invalid/private", {maxAttempts:1,now:()=>new Date("2026-11-24T17:00:00Z"),readContext:async()=>{throw new Error("private-url");}});
    assert(!failed.ok && failed.reason === "stale_event" && !failed.detail?.includes("private-url"), "failed fallback cannot reuse past event or leak error");
  } finally { globalThis.fetch = original; }
}
console.log("OK announce-sheet-fetch-selftest (offline unless --live)");
