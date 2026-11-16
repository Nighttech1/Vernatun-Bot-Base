/**
 * Проверка цепочки ИИ для викторины по материалу (/quiz content), в т.ч. серия из 2 вопросов и режим 2.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { generateQuizBatchFromMaterial } from "../src/quiz/generateContentQuiz.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const keys = {
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() ?? "",
  polzaApiKey: process.env.POLZA_API_KEY?.trim() ?? "",
};

const FIXTURE = `Учебный фрагмент (тест бота):
- ես եմ — я есть
- դու ես — ты есть  
- նա է — он/она есть
Вопрос к ученикам: как переводится «я есть»?`;

/** Буквы армянского алфавита в варианте — рядом должна быть подсказка (…) с кириллицей. */
const ARMENIAN_IN_OPTION = /[\u0530-\u058F]/;
const RU_IN_PARENS = /\([^)]*[а-яёА-ЯЁ][^)]*\)/;

function assertOptionsArmenianThenRuGloss(quizzes: { options: string[] }[], label: string): void {
  for (const q of quizzes) {
    for (const o of q.options) {
      if (!ARMENIAN_IN_OPTION.test(o)) {
        console.error(`FAIL ${label}: в варианте нужны армянские буквы:`, o);
        process.exit(1);
      }
      if (!RU_IN_PARENS.test(o)) {
        console.error(`FAIL ${label}: нужны круглые скобки с русским переводом:`, o);
        process.exit(1);
      }
      const firstArm = o.search(ARMENIAN_IN_OPTION);
      const open = o.indexOf("(");
      if (open < 0 || firstArm < 0 || firstArm > open) {
        console.error(`FAIL ${label}: армянский текст должен быть до «(», перевод в скобках:`, o);
        process.exit(1);
      }
    }
  }
}

async function main() {
  const batch = await generateQuizBatchFromMaterial(keys, FIXTURE, 2, undefined, 1);
  if (!batch.ok) {
    console.error(`FAIL format1 ${batch.error}`);
    process.exit(1);
  }
  assertOptionsArmenianThenRuGloss(batch.quizzes, "format1");
  const [a, b] = batch.quizzes;
  console.log(
    `OK format1 batch=2 q1=${JSON.stringify(a?.question.slice(0, 80))}… q2=${JSON.stringify(b?.question.slice(0, 80))}…`,
  );
  console.log(`OK format1 sample_opt=${JSON.stringify(a?.options[0])}`);

  const mode2 = await generateQuizBatchFromMaterial(keys, FIXTURE, 1, undefined, 2);
  if (!mode2.ok) {
    console.error(`FAIL format2 ${mode2.error}`);
    process.exit(1);
  }
  assertOptionsArmenianThenRuGloss(mode2.quizzes, "format2");
  const q = mode2.quizzes[0];
  console.log(`OK format2 q=${JSON.stringify(q?.question)} opts=${JSON.stringify(q?.options)}`);

  const mode3 = await generateQuizBatchFromMaterial(keys, FIXTURE, 1, undefined, 3);
  if (!mode3.ok) {
    console.error(`FAIL format3 ${mode3.error}`);
    process.exit(1);
  }
  const q3 = mode3.quizzes[0];
  console.log(`OK format3 q=${JSON.stringify(q3?.question)} opts=${JSON.stringify(q3?.options)}`);
  process.exit(0);
}

void main();
