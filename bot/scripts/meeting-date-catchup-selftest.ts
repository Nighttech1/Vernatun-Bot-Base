import {
  isBeforeMeetingDay,
  parseMeetingDateYmd,
  todayYmdMoscow,
} from "../src/modules/broadcaster/meetingDateParse.js";
import {
  shouldSendCatchUpInvite,
} from "../src/modules/broadcaster/catchUpInvite.js";
import { CHECKIN_START_TEXT_ARMENIAN } from "../src/modules/broadcaster/registerBroadcaster.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

assert(parseMeetingDateYmd("суббота 13 июня 16:00, SunVolley", new Date("2026-06-01")) === "2026-06-13", "parse june 13");
assert(parseMeetingDateYmd("19 мая 2026") === "2026-05-19", "parse may 19");
assert(parseMeetingDateYmd("без даты") === null, "no date");
assert(parseMeetingDateYmd("📅 Дата и время: 10.11.26, 20:00") === "2026-11-10", "actual Sheet short-year date");
assert(parseMeetingDateYmd("10.11.2026 20:00") === "2026-11-10", "explicit four-digit year");
assert(parseMeetingDateYmd("29.02.2024") === "2024-02-29", "valid leap day");
for (const invalid of ["29.02.2026", "31.04.2026", "00.11.2026", "10.13.26", "10.11.20260", "2026-11-10", "https://x/10.11.26"]) {
  assert(parseMeetingDateYmd(invalid) === null, `invalid or non-dotted date ${invalid}`);
}

assert(isBeforeMeetingDay("2026-06-13", new Date("2026-06-12T12:00:00Z")), "day before meeting");
assert(!isBeforeMeetingDay("2026-06-13", new Date("2026-06-13T08:00:00Z")), "meeting day itself");
assert(!isBeforeMeetingDay("2026-06-13", new Date("2026-06-14T08:00:00Z")), "after meeting");

assert(shouldSendCatchUpInvite("2026-06-13", new Date("2026-06-12T12:00:00Z")), "catch-up yes");
assert(!shouldSendCatchUpInvite("2026-06-13", new Date("2026-06-13T12:00:00Z")), "catch-up no on day");
assert(!shouldSendCatchUpInvite(null), "catch-up no without date");

assert(CHECKIN_START_TEXT_ARMENIAN.includes("Հետևիր"), "armenian follow imperative");
assert(!CHECKIN_START_TEXT_ARMENIAN.includes("Հետևես"), "no old armenian form");

console.log("OK meeting-date-catchup:selftest", { today: todayYmdMoscow() });
