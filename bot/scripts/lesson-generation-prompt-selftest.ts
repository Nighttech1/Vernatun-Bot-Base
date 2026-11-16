/**
 * Офлайн: встроенный промт анонсов (константа по умолчанию).
 */
import assert from "node:assert/strict";
import { DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT } from "../src/content/lessonAnnounceFromPhoto.js";
import { LESSON_ANNOUNCE_GENERATION_JSON_CONTRACT } from "../src/content/lessonAnnounceGenerationPayload.js";

function main(): void {
  assert.ok(
    DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT.includes("Вернатун"),
    "встроенный промт должен описывать клуб",
  );
  assert.ok(DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT.length > 80);
  assert.ok(
    DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT.includes("announcement"),
    "промт должен ссылаться на JSON-поле announcement",
  );
  assert.ok(
    DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT.includes("два"),
    "промт должен требовать два варианта опроса",
  );
  assert.ok(
    LESSON_ANNOUNCE_GENERATION_JSON_CONTRACT.includes("СТРОГОЕ ПРАВИЛО"),
    "контракт JSON должен содержать строгое правило про явку",
  );
  assert.ok(
    DEFAULT_LESSON_ANNOUNCE_GENERATION_SYSTEM_PROMPT.includes("не пиши слово «ты»"),
    "промт должен запрещать обращение на «ты» в анонсе",
  );
  console.log("lesson-generation-prompt:selftest OK");
}

main();
