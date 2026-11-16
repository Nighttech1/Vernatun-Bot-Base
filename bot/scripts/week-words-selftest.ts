/**
 * Офлайн-проверка списка «10 слов недели» и разбора хвостов /quiz … words.
 */
import assert from "node:assert/strict";
import {
  formatWeekWordsQuizMaterial,
  formatWeekWordsTelegram,
  parseWeekWordsListJson,
} from "../src/content/weekWordsTypes.js";
import {
  commandTailEndsWithWords,
  parseQuizCommandTail,
} from "../src/quiz/questionContentArgs.js";

function mk10(): unknown {
  const base = { tr: "barev", ru: "привет" };
  const hy = ["Բարև", "Շնորհակալություն", "Այո", "Ոչ", "Խնդրեմ", "Լավ", "Օրը", "Գիշեր", "Ջուր", "Հաց"];
  return { entries: hy.map((h) => ({ hy: h, ...base })) };
}

function main(): void {
  const obj = mk10();
  const arr = (obj as { entries: unknown }).entries;
  const parsed = parseWeekWordsListJson(arr);
  assert.ok(parsed);
  const text = formatWeekWordsTelegram(parsed);
  assert.ok(text.includes("1. Բարև"), text);

  assert.equal(parseWeekWordsListJson(arr.slice(0, 9)), null);

  assert.ok(formatWeekWordsQuizMaterial(parsed!).includes("РЕЖИМ «ТОЛЬКО СПИСОК НЕДЕЛИ»"));

  assert.deepEqual(parseQuizCommandTail("words"), {
    useWeekWords: true,
    mode: null,
    restAfterMode: "",
    batchCountOverride: null,
    batchIntervalOverride: null,
  });
  assert.deepEqual(parseQuizCommandTail("3 12 words").useWeekWords, true);

  assert.equal(commandTailEndsWithWords("/question_1 words", "question_1"), true);
  assert.equal(commandTailEndsWithWords("/question_1 foo words", "question_1"), true);
  assert.equal(commandTailEndsWithWords("/question_1 word", "question_1"), false);

  console.log("OK week-words:selftest");
}

main();
