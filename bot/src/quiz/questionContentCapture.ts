import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isClubGroupAdmin } from "../admin/privateAuth.js";
import { clearCartelWelcomePendingCaptures } from "../admin/sayHiCartelCommands.js";
import {
  cancelAwaitingQuizMaterialReplaceOnly,
  isAwaitingQuizMaterialReplaceOnly,
  startAwaitingQuizMaterialReplaceOnly,
} from "./quizMaterialReplaceOnlyWait.js";
import { appendLessonWordsHistory } from "../knowledge/knowledgeMemory.js";

const QUESTION_CONTENT_WAIT_MS = 15 * 60 * 1000;
const MAX_MATERIAL_CHARS = 14_000;
const PREVIEW_CHARS = 3200;

type Pending = { timer: NodeJS.Timeout; count: number; intervalMin: number };

/** Ожидание текста материала после /quiz content [N] [M] — только запись в БД, без ИИ. */
export const awaitingQuestionContentState = new Map<number, Pending>();

export function cancelQuestionContentWait(userId: number): void {
  const p = awaitingQuestionContentState.get(userId);
  if (p) clearTimeout(p.timer);
  awaitingQuestionContentState.delete(userId);
}

/**
 * /quiz_content без аргументов: показать сохранённый материал и ждать следующее сообщение — только запись в БД.
 */
export async function beginQuizStoredMaterialReplaceWait(
  ctx: Context,
  prisma: PrismaClient,
): Promise<void> {
  const uid = ctx.from?.id;
  if (uid == null) return;

  cancelQuestionContentWait(uid);
  cancelAwaitingQuizMaterialReplaceOnly(uid);
  clearCartelWelcomePendingCaptures(uid);
  startAwaitingQuizMaterialReplaceOnly(uid);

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
      ? "(пока пусто — следующим сообщением можно задать первый материал)"
      : raw.length > PREVIEW_CHARS
        ? `${raw.slice(0, PREVIEW_CHARS)}\n\n… ещё ${raw.length - PREVIEW_CHARS} символов (полный текст хранится в базе).`
        : raw;

  await ctx.reply(
    `Сохранённый материал для ИИ-викторин: ${raw.length} символов.\n` +
      `Серия по команде /quiz: ${count} викторин, пауза ${intervalMin} мин.\n\n` +
      `────────\n${preview}\n────────\n\n` +
      "Следующим сообщением пришлите новый материал — запишу в базу. Нейросеть сразу не запускаю; викторины появятся после /quiz или /question.\n" +
      "Если вместо текста отправите любую команду (строка начинается с /) — ввод отменится, старый материал не изменится.\n\n" +
      "Число викторин и паузу без смены текста: /quiz_batch. Сброс ожидания: /quiz_content_cancel",
  );
}

export function beginQuestionContentWait(
  ctx: Context,
  opts: { count: number; intervalMin: number },
  extraFirstParagraph?: string,
): void {
  const uid = ctx.from?.id;
  if (uid == null) return;

  cancelQuestionContentWait(uid);
  cancelAwaitingQuizMaterialReplaceOnly(uid);
  clearCartelWelcomePendingCaptures(uid);
  const timer = setTimeout(() => {
    awaitingQuestionContentState.delete(uid);
  }, QUESTION_CONTENT_WAIT_MS);
  awaitingQuestionContentState.set(uid, { timer, count: opts.count, intervalMin: opts.intervalMin });

  const head =
    extraFirstParagraph?.trim() && extraFirstParagraph.trim().length > 0
      ? `${extraFirstParagraph.trim()}\n\n`
      : "";

  void ctx.reply(
    `${head}` +
      `Параметры серии (запишу вместе с текстом): ${opts.count} викторин, пауза между постами: ${opts.intervalMin} минут ` +
      `(ноль значит подряд с паузой около четырёх секунд — так устроены ограничения Telegram).\n\n` +
      "Пришлите следующим сообщением только материал урока (список слов, фрагмент учебника и т.п.). Я только сохраню его в базу и отвечу, что запись прошла. Нейросеть и опросы в чат не запускаю — для этого отдельно: /quiz или, например, /quiz 2 content 2 1 по уже сохранённому тексту.\n\n" +
      "Отмена: /quiz_content_cancel",
  );
}

export function registerQuestionContentCapture(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();

    const text = msg.text;

    if (text.startsWith("/")) {
      if (awaitingQuestionContentState.has(uid)) {
        cancelQuestionContentWait(uid);
      }
      if (isAwaitingQuizMaterialReplaceOnly(uid)) {
        cancelAwaitingQuizMaterialReplaceOnly(uid);
      }
      return next();
    }

    if (isAwaitingQuizMaterialReplaceOnly(uid)) {
      if (ctx.chat?.type !== "private") {
        cancelAwaitingQuizMaterialReplaceOnly(uid);
        return next();
      }

      cancelAwaitingQuizMaterialReplaceOnly(uid);

      const admin = await isClubGroupAdmin(ctx.telegram, env, uid);
      if (!admin) {
        await ctx.reply("Нужны права администратора в группе клуба (тестовой или основной).");
        return;
      }

      const material = text.trim();
      if (!material) {
        await ctx.reply("Пустое сообщение — материал не менялся. Снова: /quiz_content");
        return;
      }
      if (material.length > MAX_MATERIAL_CHARS) {
        await ctx.reply(`Слишком длинно (больше ${MAX_MATERIAL_CHARS} символов). Разбейте на части или сократите.`);
        return;
      }

      const cfg = await prisma.contentConfig.findUnique({
        where: { id: 1 },
        select: { lastQuizContentMaterial: true },
      });
      const previous = cfg?.lastQuizContentMaterial?.trim() ?? "";
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { lastQuizContentMaterial: material },
      });
      if (previous.length > 0 && previous !== material) {
        await appendLessonWordsHistory(previous, "replace via /quiz_content");
      }
      await ctx.reply(
        `Материал сохранён (${material.length} символов). Запуск серии: /quiz или /question. Параметры серии (число и пауза): /quiz_batch.`,
      );
      return;
    }

    if (!awaitingQuestionContentState.has(uid)) return next();

    if (ctx.chat?.type !== "private") {
      cancelQuestionContentWait(uid);
      return next();
    }

    const pending = awaitingQuestionContentState.get(uid)!;
    const { count, intervalMin } = pending;
    cancelQuestionContentWait(uid);

    const admin = await isClubGroupAdmin(ctx.telegram, env, uid);
    if (!admin) {
      await ctx.reply("Нужны права администратора в группе клуба (тестовой или основной).");
      return;
    }

    const material = text.trim();
    if (!material) {
      await ctx.reply("Пустое сообщение — сброс. Снова: /quiz content [N] [минуты] или материал без немедленного запуска: /quiz_content");
      return;
    }
    if (material.length > MAX_MATERIAL_CHARS) {
      await ctx.reply(`Слишком длинно (больше ${MAX_MATERIAL_CHARS} символов). Разбейте на части или сократите.`);
      return;
    }

    const cfg = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { lastQuizContentMaterial: true },
    });
    const previous = cfg?.lastQuizContentMaterial?.trim() ?? "";
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: {
        lastQuizContentMaterial: material,
        quizBatchLastCount: count,
        quizBatchLastIntervalMinutes: intervalMin,
      },
    });
    if (previous.length > 0 && previous !== material) {
      await appendLessonWordsHistory(previous, "replace via /quiz content");
    }
    await ctx.reply(
      `Готово: материал для викторин сохранён (${material.length} символов). Параметры серии: ${count} викторин, пауза ${intervalMin} мин.\n\n` +
        "Запуск нейросети и опросов в чат: /quiz (по сохранённому тексту). Нужны другой режим и числа без повторной отправки урока — например /quiz 2 content 2 1.",
    );
  });
}
