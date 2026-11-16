/**
 * Проверка разбора команд: /quiz_content без хвоста → режим «только материал»; с числами → серия.
 */
import {
  commandTailFromMessageText,
  hasQuizContentNumericBatchArgs,
  parseQuestionContentAltPayload,
} from "../src/quiz/questionContentArgs.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
}

function main(): void {
  assert(commandTailFromMessageText("/quiz_content", "quiz_content") === "", "bare quiz_content tail");
  assert(commandTailFromMessageText("/quiz_content@SomeBot", "quiz_content") === "", "bare with bot suffix");
  assert(commandTailFromMessageText("/quiz_content 3 5", "quiz_content") === "3 5", "numeric tail");
  const a = parseQuestionContentAltPayload("3 5");
  assert(a.count === 3 && a.intervalMin === 5, "parse 3 5");
  assert(hasQuizContentNumericBatchArgs("content 2 1"), "content has batch");
  assert(!hasQuizContentNumericBatchArgs("content"), "content bare");
  assert(!hasQuizContentNumericBatchArgs("foo 2"), "not content");
  console.log("OK quiz-content-wait:selftest");
}

main();
