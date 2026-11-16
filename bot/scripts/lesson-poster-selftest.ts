/**
 * Офлайн-проверка сборки промта постера занятия (ч.13), без вызова Images API.
 */
import assert from "node:assert/strict";
import { buildLessonPosterPrompt } from "../src/llm/lessonPosterImage.ts";

function main(): void {
  const sample =
    "📅 Суббота 12:00\nТема: приветствия\nКороткое описание занятия для плаката.";
  const p = buildLessonPosterPrompt(sample);
  assert.ok(p.includes("Суббота 12:00"));
  assert.ok(p.includes("LOCKED VISUAL DESIGN"));
  assert.ok(p.length <= 4000, `prompt length ${p.length}`);

  const empty = buildLessonPosterPrompt("   ");
  assert.ok(empty.includes("---USER TEXT---"));

  console.log("OK lesson-poster-selftest");
}

main();
