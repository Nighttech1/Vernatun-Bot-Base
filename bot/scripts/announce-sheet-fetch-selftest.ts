import {
  extractSheetNoteFromBrief,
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
import { env } from "../src/env.js";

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

console.log("--- brief for LLM ---");
console.log(brief);
console.log("--- preview ---");
console.log(preview);

const live = process.argv.includes("--live");
if (live) {
  console.log("--- live fetch ---", env.announceSheetWebAppUrl);
  const r = await fetchAnnouncementFromSheet(env.announceSheetWebAppUrl);
  if (!r.ok) {
    console.error("LIVE FAIL:", r.reason, r.detail ?? "");
    process.exit(1);
  }
  console.log("LIVE event:", r.event);
  console.log("LIVE brief:\n", r.brief);
} else {
  const r = await fetchAnnouncementFromSheet(env.announceSheetWebAppUrl);
  if (r.ok) {
    console.log("LIVE OK (unexpected without --live flag):", r.event);
  } else {
    console.log("live probe (no --live):", r.reason, r.detail ?? "");
  }
}

console.log("OK announce-sheet-fetch-selftest");
