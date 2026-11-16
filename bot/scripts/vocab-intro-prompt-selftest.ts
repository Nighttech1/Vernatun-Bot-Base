import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getVocabPostIntroPrompt,
  resetVocabPostIntroPrompt,
  setVocabPostIntroPrompt,
  VOCAB_POST_INTRO_DEFAULT_PROMPT,
} from "../src/llm/vocabPostIntroPrompt.js";
import {
  normalizeManualVocabPostIntro,
  sanitizeVocabPostIntro,
  vocabPostIntroMentionsMeetingDate,
} from "../src/modules/vocabRenderer/extractVocabWordsFromAnnounce.js";
import { VOCAB_POST_INTRO_PROMPT_PATH } from "../src/modules/shared/paths.js";

assert.equal(vocabPostIntroMentionsMeetingDate("Встреча 12.04 в 19:00"), true);
assert.equal(vocabPostIntroMentionsMeetingDate("Увидимся в субботу"), true);
assert.equal(vocabPostIntroMentionsMeetingDate("15 апреля ждём вас"), true);
assert.equal(vocabPostIntroMentionsMeetingDate("Лексика для нашей следующей встречи"), false);

const theme = "чаепитие";
const words = [] as const;
const good = sanitizeVocabPostIntro(
  "Лексика для нашей следующей встречи — слова про чай",
  theme,
  words,
);
assert.match(good, /лексик|слов/i);
assert.equal(vocabPostIntroMentionsMeetingDate(good), false);

const dated = sanitizeVocabPostIntro("Слова на встречу 12.04", theme, words);
assert.equal(dated.includes("12.04"), false);
assert.match(dated, /следующ/i);

const noLex = sanitizeVocabPostIntro("Ждём вас на тёплой встрече клуба", theme, words);
assert.match(noLex, /лексик|слов/i);

const manual = normalizeManualVocabPostIntro("Моя подпись для канала — вручную");
assert.ok(manual.ok);
if (manual.ok) assert.ok(manual.text.length >= 12);
assert.equal(normalizeManualVocabPostIntro("коротко").ok, false);

const bak = path.join(os.tmpdir(), `vocab_post_intro_prompt.bak.${Date.now()}.json`);
let hadFile = false;
try {
  await fs.copyFile(VOCAB_POST_INTRO_PROMPT_PATH, bak);
  hadFile = true;
} catch {
  /* no file yet */
}

try {
  await resetVocabPostIntroPrompt();
  const def = await getVocabPostIntroPrompt();
  assert.ok(def.includes("следующей встречи") || def.includes("лексик"));
  assert.ok(def.length >= VOCAB_POST_INTRO_DEFAULT_PROMPT.length - 50);

  const custom =
    "Пиши одно русское предложение: это слова для следующей встречи, без дат и без списка слов.";
  await setVocabPostIntroPrompt(custom);
  assert.equal(await getVocabPostIntroPrompt(), custom);

  await resetVocabPostIntroPrompt();
  assert.ok((await getVocabPostIntroPrompt()).includes("Вернатун"));
} finally {
  if (hadFile) {
    await fs.copyFile(bak, VOCAB_POST_INTRO_PROMPT_PATH);
  } else {
    await fs.unlink(VOCAB_POST_INTRO_PROMPT_PATH).catch(() => {});
  }
  await fs.unlink(bak).catch(() => {});
}

console.log("OK vocab-intro-prompt:selftest");
