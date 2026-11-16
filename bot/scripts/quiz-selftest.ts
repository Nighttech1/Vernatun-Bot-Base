/**
 * Проверка: в БД есть активные вопросы викторины и корректный JSON вариантов.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadEnv } from "dotenv";
import { PrismaClient } from "@prisma/client";
import { normalizeQuizRow } from "../src/quiz/quizHelpers.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const prisma = new PrismaClient();

async function main() {
  const n = await prisma.quizQuestion.count({ where: { isActive: true } });
  if (n < 1) {
    console.error("FAIL: нет активных quiz_questions (запустите npm run db:seed)");
    process.exit(1);
  }
  const one = await prisma.quizQuestion.findFirst({ where: { isActive: true } });
  if (!one || !normalizeQuizRow(one)) {
    console.error("FAIL: первая запись викторины битая (options_json / correct_index)");
    process.exit(1);
  }
  console.log(`OK active_quiz_questions=${n} sample_id=${one.id}`);
  process.exit(0);
}

void main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => void prisma.$disconnect());
