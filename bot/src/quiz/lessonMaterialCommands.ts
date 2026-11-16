import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateClubAdmin } from "../admin/privateAuth.js";
import { beginQuestionContentWait } from "./questionContentCapture.js";
import { parseQuestionContentPayload } from "./questionContentArgs.js";

const PREVIEW_CHARS = 3200;

/**
 * Отдельные команды для учебного материала викторин (тот же столбец last_quiz_content_material).
 */
export function registerLessonMaterialCommands(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("lesson_material", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return;
    const tail = msg.text.split(/\s+/).slice(1).join(" ").trim();
    if (tail.length > 0) {
      await ctx.reply(
        "Команда /lesson_material принимает только текст следующим сообщением, без чисел.\n" +
          "Если хотите задать параметры серии (N и M), используйте: /quiz content N M",
      );
      return;
    }
    const args = parseQuestionContentPayload("content");
    beginQuestionContentWait(
      ctx,
      args,
      "Команда /lesson_material сохраняет только текст урока: материал пойдёт в нейросеть для викторин и для команды /week_words (10 слов недели).",
    );
  });

  bot.command("lesson_material_view", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: {
        lastQuizContentMaterial: true,
        quizBatchLastCount: true,
        quizBatchLastIntervalMinutes: true,
      },
    });
    const raw = cfg?.lastQuizContentMaterial?.trim() ?? "";
    const count = cfg?.quizBatchLastCount ?? 1;
    const intervalMin = cfg?.quizBatchLastIntervalMinutes ?? 0;
    const preview =
      raw.length === 0
        ? "(пока пусто)"
        : raw.length > PREVIEW_CHARS
          ? `${raw.slice(0, PREVIEW_CHARS)}\n\n… ещё ${raw.length - PREVIEW_CHARS} символов.`
          : raw;

    await ctx.reply(
      `Параметры серии /quiz: ${count} викторин, пауза ${intervalMin} мин.\n` +
        `Длина материала: ${raw.length} символов.\n\n` +
        `────────\n${preview}\n────────\n\n` +
        "Изменить текст: /lesson_material или /quiz content (далее одним сообщением пришлите новый материал).\n" +
        "Очистить: /lesson_material_clear",
    );
  });

  bot.command("lesson_material_clear", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { lastQuizContentMaterial: null },
    });
    await ctx.reply(
      "Сохранённый учебный материал для викторин и карточек очищен в базе данных.\n" +
        "Чтобы снова запускать /quiz, сначала загрузите новый текст через /lesson_material или /quiz content.",
    );
  });
}
