import fs from "node:fs/promises";
import { VOCAB_BG_PROMPT_PATH } from "../src/modules/shared/paths.js";
import type { VocabWordEntry } from "../src/modules/vocabRenderer/vocabWord.js";
import {
  buildVocabBackgroundPrompt,
  composeThemeImagePrompt,
  getVocabBgPromptSummary,
  resetVocabBgBasePrompt,
  setVocabBgBasePrompt,
  VOCAB_BG_DEFAULT_BASE_PROMPT,
} from "../src/llm/generateVocabBackground.js";

const sampleWords: VocabWordEntry[] = [
  {
    armenian_word: "դպրոց",
    transcription: "dprots",
    russian_translation: "школа",
  },
  {
    armenian_word: "գիրք",
    transcription: "girk",
    russian_translation: "книга",
  },
];

const backup = await fs.readFile(VOCAB_BG_PROMPT_PATH, "utf8").catch(() => null);

const custom = "TEST vocab bg prompt selftest — warm illustration, no text on image.";
await setVocabBgBasePrompt(custom);
const s1 = await getVocabBgPromptSummary();
if (s1.baseSystemPrompt !== custom) {
  console.error("FAIL: setVocabBgBasePrompt not persisted", s1.baseSystemPrompt.slice(0, 80));
  process.exit(1);
}

await resetVocabBgBasePrompt();
const s2 = await getVocabBgPromptSummary();
if (s2.baseSystemPrompt !== VOCAB_BG_DEFAULT_BASE_PROMPT.trim()) {
  console.error("FAIL: resetVocabBgBasePrompt");
  process.exit(1);
}
if (!s2.sceneVariant || s2.variantsCount < 1) {
  console.error("FAIL: scene variant missing");
  process.exit(1);
}
if (/Mount Ararat|Lake Sevan|Traditional market/i.test(s2.sceneVariant)) {
  console.error("FAIL: mood variants must not force tourist clichés:", s2.sceneVariant);
  process.exit(1);
}
if (!VOCAB_BG_DEFAULT_BASE_PROMPT.includes("ARMENIAN UNDERTONE")) {
  console.error("FAIL: default base missing ARMENIAN UNDERTONE section");
  process.exit(1);
}
if (!VOCAB_BG_DEFAULT_BASE_PROMPT.includes("STRICT NO TEXT")) {
  console.error("FAIL: default base missing STRICT NO TEXT");
  process.exit(1);
}

const aiScene =
  "Vertical painterly classroom scene for Armenian club Vernatun: adults studying school subjects together, soft morning light, warm stone walls, calm center for overlay.";
const composed = composeThemeImagePrompt({
  aiImagePrompt: aiScene,
  styleRules: VOCAB_BG_DEFAULT_BASE_PROMPT,
  sceneVariant: s2.sceneVariant,
});
if (!composed.includes(aiScene.slice(0, 40))) {
  console.error("FAIL: composeThemeImagePrompt missing AI scene");
  process.exit(1);
}
if (!composed.includes("STYLE RULES FROM CLUB")) {
  console.error("FAIL: composeThemeImagePrompt missing style rules");
  process.exit(1);
}
if (!composed.includes("STRICT NO TEXT")) {
  console.error("FAIL: composeThemeImagePrompt missing no-text tail");
  process.exit(1);
}

const built = buildVocabBackgroundPrompt({
  baseSystemPrompt: VOCAB_BG_DEFAULT_BASE_PROMPT,
  sceneVariant: s2.sceneVariant,
  topicTitle: "Прилагательные для школьных предметов",
  words: sampleWords,
});
if (!built.includes("ANNOUNCE THEME")) {
  console.error("FAIL: prompt missing ANNOUNCE THEME block");
  process.exit(1);
}
if (!built.includes("Прилагательные для школьных предметов")) {
  console.error("FAIL: prompt missing topic title");
  process.exit(1);
}
if (!built.includes("школа") || !built.includes("книга")) {
  console.error("FAIL: prompt missing russian word hints");
  process.exit(1);
}
if (built.indexOf("ANNOUNCE THEME") > built.indexOf("MOOD / LIGHTING")) {
  console.error("FAIL: announce theme block should precede mood hint");
  process.exit(1);
}
if (!built.includes("STRICT NO-TEXT RULE") || !built.includes("chalkboard")) {
  console.error("FAIL: prompt missing strict no-text rule for backgrounds");
  process.exit(1);
}
if (!built.toLowerCase().includes("do not default to tourist") && !built.includes("generic Armenia postcard")) {
  console.error("FAIL: prompt should discourage generic postcard overriding theme");
  process.exit(1);
}

if (backup !== null) {
  await fs.writeFile(VOCAB_BG_PROMPT_PATH, backup, "utf8");
} else {
  await resetVocabBgBasePrompt();
}

console.log("OK vocab-bg-prompt:selftest", { variants: s2.variantsCount, composedLen: composed.length });
