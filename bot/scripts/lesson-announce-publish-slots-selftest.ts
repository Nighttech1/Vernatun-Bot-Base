/**
 * Офлайн-проверка разбора строк для /lesson_announce_publish_slots add …
 */
import assert from "node:assert/strict";
import { parsePublishSlotLine } from "../src/content/lessonAnnouncePublishSlots.js";

function main(): void {
  const a = parsePublishSlotLine("24.04.2026 19:00 Ереван, ул. X");
  assert.ok(a);
  assert.equal(a!.ymd, "2026-04-24");
  assert.equal(a!.hour, 19);
  assert.equal(a!.minute, 0);
  assert.equal(a!.place, "Ереван, ул. X");

  const b = parsePublishSlotLine("2026-05-01 09:30");
  assert.ok(b);
  assert.equal(b!.ymd, "2026-05-01");
  assert.equal(b!.place, "");

  assert.equal(parsePublishSlotLine("99.04.2026 10:00"), null);
  assert.equal(parsePublishSlotLine("2026-04-24"), null);

  console.log("OK lesson-announce-publish-slots:selftest");
}

main();
