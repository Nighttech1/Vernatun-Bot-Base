import { buildAiKeys } from "../src/llm/keys.js";
import { generateVocabBackgroundImage } from "../src/llm/generateVocabBackground.js";
import { env } from "../src/env.js";

const keys = buildAiKeys(env);
const words = [
  { armenian_word: "բարև", transcription: "barev", russian_translation: "привет" },
  { armenian_word: "հաց", transcription: "hats", russian_translation: "хлеб" },
];

const r = await generateVocabBackgroundImage(keys, "Тест selftest", words);
if (!r.ok) {
  console.error("FAIL vocab-bg:selftest", r.error);
  process.exit(1);
}
if (r.buffer.length < 500) {
  console.error("FAIL: buffer too small", r.buffer.length);
  process.exit(1);
}
console.log("OK vocab-bg:selftest", { bytes: r.buffer.length });
