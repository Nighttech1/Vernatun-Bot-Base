/** Pure campaign date boundary checks: no model, network, Telegram or live files. */
import assert from "node:assert/strict";
import { checkInviteMeetingFreshness } from "../src/modules/broadcaster/inviteMeetingFreshness.js";

const now = new Date("2026-11-10T21:00:00.000Z"); // November11 in Moscow.
assert.deepEqual(checkInviteMeetingFreshness("Встреча 10.11.26", now), { ok: false, reason: "past" });
assert.deepEqual(checkInviteMeetingFreshness("Встреча 11.11.2026", now), { ok: true, meetingDateYmd: "2026-11-11" });
assert.deepEqual(checkInviteMeetingFreshness("Встреча 14 ноября 2026, 15:00", now), { ok: true, meetingDateYmd: "2026-11-14" });
assert.deepEqual(checkInviteMeetingFreshness("14.11.26; повтор: 14 ноября 2026", now), { ok: true, meetingDateYmd: "2026-11-14" });
for (const text of ["14 ноября", "31.02.2028", "29 февраля 2027", "00.12.2026", "31.13.2026"]) {
  assert.deepEqual(checkInviteMeetingFreshness(text, now), { ok: false, reason: "invalid" }, text);
}
assert.deepEqual(checkInviteMeetingFreshness("29.02.2028", now), { ok: true, meetingDateYmd: "2028-02-29" });
assert.deepEqual(checkInviteMeetingFreshness("14.11.26 или 21.11.2026", now), { ok: false, reason: "ambiguous" });
assert.deepEqual(checkInviteMeetingFreshness("Встречаемся скоро", now), { ok: false, reason: "missing" });
assert.equal(checkInviteMeetingFreshness("10.11.2026", new Date("2026-11-10T20:59:59.000Z")).ok, true);
assert.equal(checkInviteMeetingFreshness("10.11.2026", new Date("2026-11-10T21:00:00.000Z")).ok, false);
console.log("OK invite-meeting-freshness: explicit valid unambiguous today/future Moscow dates only; expired/yearless/impossible/missing reject");
