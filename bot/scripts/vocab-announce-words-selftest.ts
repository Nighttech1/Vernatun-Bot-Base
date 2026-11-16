import assert from "node:assert/strict";
import sharp from "sharp";
import {
  extractVocabWordsForTheme,
  parseVocabWordsFromAnnounceJson,
  sanitizeVocabPostIntro,
  vocabPostIntroMentionsMeetingDate,
} from "../src/modules/vocabRenderer/extractVocabWordsFromAnnounce.js";
import { buildVocabMediaGroup } from "../src/modules/vocabRenderer/publishVocab.js";
import {
  weekWordsToVocabEntries,
  splitVocabWordsForTwoCards,
} from "../src/modules/vocabRenderer/vocabWord.js";
import {
  buildVocabCaption,
  createSelftestBackgroundBuffer,
  renderVocabCardPair,
  VOCAB_LAYOUT,
} from "../src/modules/vocabRenderer/renderVocabCard.js";

process.env.VOCAB_SKIP_AI = "1";

const hy = ["Բարև", "Շնորհակալություն", "Այո", "Ոչ", "Խնդրեմ", "Լավ", "Ջուր", "Հաց", "Գիրք", "Ընկեր"];
const raw = {
  theme: "Встреча клуба",
  postIntro: "Лексика для нашей следующей встречи — слова по теме клуба",
  imagePrompt:
    "Vertical painterly scene of friends talking sincerely around a wooden table at dusk, apricot-gold light, warm stone courtyard, calm center for overlay, no text or logos.",
  entries: hy.map((h, i) => ({ hy: h, tr: `t${i + 1}`, ru: `перевод ${i + 1}` })),
};

const parsed = parseVocabWordsFromAnnounceJson(raw);
assert.ok(parsed, "parseVocabWordsFromAnnounceJson");
assert.equal(parsed!.theme, "Встреча клуба");
assert.ok(parsed!.imagePrompt.length >= 80);
assert.ok(parsed!.postIntro.length >= 12);
assert.equal(parsed!.entries.length, 10);

assert.equal(parseVocabWordsFromAnnounceJson({ theme: "x", entries: raw.entries.slice(0, 9) }), null);
assert.equal(parseVocabWordsFromAnnounceJson({ theme: "", entries: raw.entries }), null);
assert.equal(
  parseVocabWordsFromAnnounceJson({ theme: "Тема", imagePrompt: "too short", entries: raw.entries }),
  null,
);
assert.equal(
  parseVocabWordsFromAnnounceJson({
    theme: "Тема",
    postIntro: "коротко",
    imagePrompt: raw.imagePrompt,
    entries: raw.entries,
  }),
  null,
);

const wordsForSan = weekWordsToVocabEntries(parsed!.entries);
assert.equal(
  sanitizeVocabPostIntro("Повторите: Բարև — привет", parsed!.theme, wordsForSan).includes("Բարև"),
  false,
);
assert.equal(vocabPostIntroMentionsMeetingDate(parsed!.postIntro), false);
assert.equal(
  sanitizeVocabPostIntro("Слова на субботу 12.04", parsed!.theme, wordsForSan).includes("12.04"),
  false,
);
assert.match(
  sanitizeVocabPostIntro(parsed!.postIntro, parsed!.theme, wordsForSan),
  /следующ|лексик|слов/i,
);

const themeExtract = await extractVocabWordsForTheme(
  { openaiApiKey: "", polzaApiKey: "" },
  "Волейбол",
);
assert.equal(themeExtract.ok, true, "extractVocabWordsForTheme skip-ai");
if (themeExtract.ok) {
  assert.equal(themeExtract.theme, "Волейбол");
  assert.equal(themeExtract.words.length, 10);
  assert.ok(themeExtract.imagePrompt.length >= 80);
}

const media = buildVocabMediaGroup(Buffer.from("a"), Buffer.from("b"), parsed!.postIntro);
assert.equal(media.length, 2);
assert.equal(media[0]!.caption, parsed!.postIntro);
assert.equal("caption" in media[1]!, false);

const words = weekWordsToVocabEntries(parsed!.entries);
const parts = splitVocabWordsForTwoCards(words);
assert.equal(parts.first.length, 5);
assert.equal(parts.second.length, 5);
assert.equal(parts.first[0]!.armenian_word, "Բարև");
assert.equal(parts.second[0]!.armenian_word, "Լավ");

const bg = await createSelftestBackgroundBuffer();
const pair = await renderVocabCardPair(words, bg);
assert.ok(pair.ok, pair.ok ? "" : pair.error);
if (!pair.ok) process.exit(1);

assert.ok(pair.jpeg1.length > 500);
assert.ok(pair.jpeg2.length > 500);
assert.notEqual(pair.jpeg1.equals(pair.jpeg2), true, "две карточки должны отличаться текстом");

const meta1 = await sharp(pair.jpeg1).metadata();
const meta2 = await sharp(pair.jpeg2).metadata();
assert.equal(meta1.format, "jpeg");
assert.equal(meta2.format, "jpeg");
assert.equal(meta1.width, VOCAB_LAYOUT.width);
assert.equal(meta1.height, VOCAB_LAYOUT.height);
assert.equal(meta2.width, VOCAB_LAYOUT.width);
assert.equal(meta2.height, VOCAB_LAYOUT.height);

const cap1 = buildVocabCaption(pair.words1, { topicTitle: parsed!.theme, startIndex: 1, totalWords: 10 });
const cap2 = buildVocabCaption(pair.words2, { topicTitle: parsed!.theme, startIndex: 6, totalWords: 10 });
assert.ok(cap1.includes("слова 1–5 из 10"), cap1.slice(0, 120));
assert.ok(cap2.includes("слова 6–10 из 10"), cap2.slice(0, 120));
assert.ok(cap1.includes("1.\n"), cap1);
assert.ok(cap2.includes("6.\n"), cap2);
assert.ok(!cap1.includes("6.\n"), "первая подпись без слова 6");

console.log("OK vocab-announce-words:selftest", {
  theme: parsed!.theme,
  jpeg1: pair.jpeg1.length,
  jpeg2: pair.jpeg2.length,
  size: `${meta1.width}x${meta1.height}`,
});
