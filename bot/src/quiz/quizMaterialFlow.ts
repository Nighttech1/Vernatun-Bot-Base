import type { Context } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { generateQuizBatchFromMaterial, normalizeQuizFormat, type QuizLexiconScope } from "./generateContentQuiz.js";
import { scheduleQuizSeries } from "./quizBatchSchedule.js";

/**
 * Сохраняет материал и параметры серии в БД, генерирует N викторин и планирует отправку в целевой чат.
 */
export async function runMaterialQuizSeriesForAdmin(
  ctx: Context,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
  material: string,
  count: number,
  intervalMin: number,
  lexiconScope: QuizLexiconScope = "lesson",
): Promise<void> {
  const uid = ctx.from?.id;
  if (uid == null) return;

  const cfgRow = await prisma.contentConfig.upsert({
    where: { id: 1 },
    create: {
      id: 1,
      postsPerDay: 2,
      weightNews: 1,
      weightHumor: 1,
      weightDiscussion: 1,
      weightLanguage: 1,
      sourcesEnabledJson: {},
      rssFeedsJson: [],
      lastQuizContentMaterial: material,
      quizBatchLastCount: count,
      quizBatchLastIntervalMinutes: intervalMin,
    },
    update: {
      lastQuizContentMaterial: material,
      quizBatchLastCount: count,
      quizBatchLastIntervalMinutes: intervalMin,
    },
  });

  await ctx.reply(`Генерирую ${count} викторин через ИИ…`);

  const format = normalizeQuizFormat(cfgRow.quizGenerationFormat);
  const gen = await generateQuizBatchFromMaterial(
    aiKeys,
    material,
    count,
    cfgRow.quizGenerationPromptAppend,
    format,
    lexiconScope,
  );
  if (!gen.ok) {
    await ctx.reply(`Не получилось: ${gen.error}`);
    return;
  }

  await ctx.reply(
    `Готово: ${gen.quizzes.length} вопросов. Отправка в группу (шаг: ${
      intervalMin === 0 ? "~4 сек" : `${intervalMin} мин`
    } между постами).`,
  );

  scheduleQuizSeries(
    uid,
    ctx.telegram,
    prisma,
    env,
    gen.quizzes,
    intervalMin,
    (summary) => void ctx.reply(summary).catch(() => {}),
    (err) => void ctx.reply(err).catch(() => {}),
  );
}
