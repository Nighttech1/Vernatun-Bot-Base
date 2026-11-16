import {
  createSelftestBackgroundBuffer,
  renderVocabCard,
  renderVocabCardPair,
  buildVocabCaption,
  formatWordLine,
  wrapTextLines,
  VOCAB_LAYOUT,
} from "../src/modules/vocabRenderer/renderVocabCard.js";
import { rebuildVocabIndex, pickRandomWordsForTheme } from "../src/modules/vocabRenderer/vocabMdIndex.js";
import { loadPromoLogoIcon, PROMO_LAYOUT } from "../src/modules/preflightPoster/renderAnnouncePoster.js";
import sharp from "sharp";

process.env.VOCAB_SKIP_AI = "1";

const expectedLogoW = Math.round((PROMO_LAYOUT.logoIconMaxWidth * 2) / 1.5);
if (VOCAB_LAYOUT.logoIconMaxWidth !== expectedLogoW) {
  console.error("FAIL: logoIconMaxWidth", VOCAB_LAYOUT.logoIconMaxWidth, "expected", expectedLogoW);
  process.exit(1);
}
if (VOCAB_LAYOUT.clubNameGapAfterIcon !== PROMO_LAYOUT.clubNameSize) {
  console.error("FAIL: clubNameGapAfterIcon should be 1 empty line", VOCAB_LAYOUT.clubNameGapAfterIcon);
  process.exit(1);
}
if (VOCAB_LAYOUT.wordsGapAfterHeader !== PROMO_LAYOUT.clubNameSize * 2) {
  console.error("FAIL: wordsGapAfterHeader should be 2 empty lines", VOCAB_LAYOUT.wordsGapAfterHeader);
  process.exit(1);
}

const wrapped = wrapTextLines("один два три четыре пять шесть", 12);
if (wrapped.length < 2) {
  console.error("FAIL: wrapTextLines should split long text", wrapped);
  process.exit(1);
}

await rebuildVocabIndex();
const picked = await pickRandomWordsForTheme("Приветствия", 10);
if (!picked.ok) {
  console.error("FAIL: pickRandomWordsForTheme", picked.error);
  process.exit(1);
}
if (picked.words.length !== 10) {
  console.error("FAIL: expected 10 words", picked.words.length);
  process.exit(1);
}

const w0 = picked.words[0]!;
const line = formatWordLine(w0);
if (line.includes("·")) {
  console.error("FAIL: formatWordLine still uses dot separators:", line);
  process.exit(1);
}

const logo = await loadPromoLogoIcon();
if (!logo || logo.length < 32) {
  console.error("FAIL: loadPromoLogoIcon — логотип mod1 недоступен");
  process.exit(1);
}
const logoMeta = await sharp(logo).metadata();
const aspect = logoMeta.height && logoMeta.width ? logoMeta.height / logoMeta.width : 0;
if (aspect < 0.52 || aspect > 0.66) {
  console.error("FAIL: logo icon aspect out of circle range", logoMeta, "aspect", aspect);
  process.exit(1);
}

const bg = await createSelftestBackgroundBuffer();
const single = await renderVocabCard(picked.words.slice(0, 5), bg);
if (!single.ok) {
  console.error("FAIL: renderVocabCard", single.error);
  process.exit(1);
}

const pair = await renderVocabCardPair(picked.words, bg);
if (!pair.ok) {
  console.error("FAIL: renderVocabCardPair", pair.error);
  process.exit(1);
}

const meta = await sharp(pair.jpeg1).metadata();
if (meta.format !== "jpeg" || meta.width !== VOCAB_LAYOUT.width || meta.height !== VOCAB_LAYOUT.height) {
  console.error("FAIL: expected JPEG", VOCAB_LAYOUT.width, "x", VOCAB_LAYOUT.height, "got", meta);
  process.exit(1);
}

const cap = buildVocabCaption(pair.words1, {
  topicTitle: picked.topic.title,
  startIndex: 1,
  totalWords: 10,
});
if (!cap.includes(picked.words[0]!.armenian_word) && !cap.includes(pair.words1[0]!.armenian_word)) {
  console.error("FAIL: caption missing armenian word");
  process.exit(1);
}
if (!cap.includes("слова 1–5 из 10")) {
  console.error("FAIL: caption range", cap.slice(0, 100));
  process.exit(1);
}
if (!cap.includes("\n\n2.")) {
  console.error("FAIL: caption must have blank line between word blocks");
  process.exit(1);
}
const block1 = cap.split("\n\n")[1] ?? "";
if (!block1.includes("\n")) {
  console.error("FAIL: caption block must stack word/trans/translation lines");
  process.exit(1);
}

console.log("OK vocab-renderer:selftest", {
  topic: picked.topic.title,
  words: picked.words.length,
  jpegBytes: pair.jpeg1.length,
  jpeg2Bytes: pair.jpeg2.length,
  size: `${meta.width}x${meta.height}`,
  format: meta.format,
  logoMaxWidth: VOCAB_LAYOUT.logoIconMaxWidth,
  logoIconPx: `${logoMeta.width}x${logoMeta.height}`,
  clubNameGap: VOCAB_LAYOUT.clubNameGapAfterIcon,
  wordsGap: VOCAB_LAYOUT.wordsGapAfterHeader,
  wrapLines: wrapped.length,
});
