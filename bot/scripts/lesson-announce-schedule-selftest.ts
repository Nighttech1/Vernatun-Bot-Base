/**
 * Офлайн-проверка разбора дней/времени для /lesson_announce_schedule.
 */
import assert from "node:assert/strict";
import { parseDaysAndTime, parseWeekdayList } from "../src/content/lessonAnnounceSchedule.js";
import { getWallClockInTimeZone } from "../src/content/lessonAnnounceWallClock.js";

function main(): void {
  assert.deepEqual(parseWeekdayList("вт, сб"), [2, 6]);
  assert.deepEqual(parseWeekdayList("вторник и суббота"), [2, 6]);
  assert.deepEqual(parseWeekdayList(""), []);

  const p = parseDaysAndTime("вт сб 12:30");
  assert.ok(p);
  assert.equal(p!.hour, 12);
  assert.equal(p!.minute, 30);
  assert.deepEqual(p!.days, [2, 6]);

  assert.equal(parseDaysAndTime("вт"), null);
  assert.equal(parseDaysAndTime("вт 25:00"), null);

  const w = getWallClockInTimeZone(new Date("2026-04-07T15:00:00.000Z"), "Europe/Moscow");
  assert.match(w.ymd, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(w.dow >= 0 && w.dow <= 6);

  console.log("OK lesson-announce-schedule:selftest");
}

main();
