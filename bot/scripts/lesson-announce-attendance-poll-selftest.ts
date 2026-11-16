/**
 * Офлайн: лимиты Telegram, запасной опрос, парсинг JSON от ИИ.
 */
import assert from "node:assert/strict";
import {
  FALLBACK_ATTENDANCE_POLL_OPTIONS,
  FALLBACK_ATTENDANCE_POLL_QUESTION,
  normalizePollForTelegram,
} from "../src/content/lessonAnnounceAttendancePoll.js";
import { parseLessonAnnounceGenerationPayload } from "../src/content/lessonAnnounceGenerationPayload.js";

function main(): void {
  assert.ok(FALLBACK_ATTENDANCE_POLL_QUESTION.length > 0);
  assert.ok(FALLBACK_ATTENDANCE_POLL_QUESTION.length <= 300);

  const fo = [...FALLBACK_ATTENDANCE_POLL_OPTIONS];
  assert.equal(fo.length, 2);
  for (const o of fo) {
    assert.ok(o.length > 0 && o.length <= 100);
  }

  const n = normalizePollForTelegram("  Придёшь?  ", [" Да ", " Нет "]);
  assert.equal(n.question, "Придёшь?");
  assert.deepEqual(n.options, ["Да", "Нет"]);

  const fb = normalizePollForTelegram("", []);
  assert.equal(fb.question, FALLBACK_ATTENDANCE_POLL_QUESTION);
  assert.deepEqual(fb.options, [...FALLBACK_ATTENDANCE_POLL_OPTIONS]);

  const raw = JSON.stringify({
    announcement: "Встреча в субботу!",
    pollQuestion: "Кто в деле?",
    pollOptions: ["Я!", "Не смогу"],
  });
  const p = parseLessonAnnounceGenerationPayload(raw);
  assert.ok(p);
  assert.equal(p!.announcement, "Встреча в субботу!");
  assert.equal(p!.pollQuestion, "Кто в деле?");
  assert.deepEqual(p!.pollOptions, ["Я!", "Не смогу"]);

  assert.equal(parseLessonAnnounceGenerationPayload("{}"), null);
  assert.equal(parseLessonAnnounceGenerationPayload('{"announcement":"x"}'), null);

  const fenced = "```json\n" + raw + "\n```";
  assert.ok(parseLessonAnnounceGenerationPayload(fenced));

  const fourOpts = JSON.stringify({
    announcement: "Тест",
    pollQuestion: "?",
    pollOptions: ["Буду", "Не буду", "Лишнее", "Ещё"],
  });
  const trim = parseLessonAnnounceGenerationPayload(fourOpts);
  assert.ok(trim);
  assert.deepEqual(trim!.pollOptions, ["Буду", "Не буду"]);

  console.log("OK lesson-announce-attendance-poll:selftest");
}

main();
