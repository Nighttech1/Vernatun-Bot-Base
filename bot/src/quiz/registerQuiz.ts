import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { isClubGroupAdmin, requirePrivateClubAdmin } from "../admin/privateAuth.js";
import { clearCartelWelcomePendingCaptures } from "../admin/sayHiCartelCommands.js";
import { registerQuizPollAnswers } from "./quizPublish.js";
import {
  beginQuestionContentWait,
  beginQuizStoredMaterialReplaceWait,
  cancelQuestionContentWait,
} from "./questionContentCapture.js";
import { cancelAwaitingQuizMaterialReplaceOnly } from "./quizMaterialReplaceOnlyWait.js";
import {
  commandTailFromMessageText,
  hasQuizContentNumericBatchArgs,
  parseQuestionContentAltPayload,
  parseQuestionContentPayload,
  parseQuizCommandTail,
} from "./questionContentArgs.js";
import { cancelScheduledQuizzesByUser } from "./quizBatchSchedule.js";
import { runMaterialQuizSeriesForAdmin } from "./quizMaterialFlow.js";
import { formatWeekWordsQuizMaterial, parseWeekWordsListJson } from "../content/weekWordsTypes.js";

const QUIZ_PROMPT_WAIT_MS = 10 * 60 * 1000;

/** Следующее текстовое сообщение после /quiz_prompt_begin — доп. указания к промпту ИИ для квизов. */
const awaitingQuizGenPromptInput = new Map<number, NodeJS.Timeout>();

function escapeHtmlQuizPrompt(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function describeQuizMode(mode: 1 | 2 | 3): string {
  if (mode === 2) {
    return (
      "Режим 2: в опросе одно армянское слово; в вариантах — армянские слова с русским переводом в скобках."
    );
  }
  if (mode === 3) {
    return (
      "Режим 3: в опросе одно русское слово (или короткая фраза), варианты ответа — на армянском."
    );
  }
  return "Режим 1: вопрос по материалу; в вариантах ответа у армянских слов в скобках — русский перевод.";
}

async function weekWordsQuizMaterial(prisma: PrismaClient): Promise<string | null> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { weekWordsListJson: true },
  });
  const entries = parseWeekWordsListJson(row?.weekWordsListJson ?? null);
  if (!entries) return null;
  return formatWeekWordsQuizMaterial(entries);
}

export function registerQuizGenPromptCapture(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();
    const text = msg.text;

    if (text.startsWith("/")) {
      if (awaitingQuizGenPromptInput.has(uid)) {
        clearTimeout(awaitingQuizGenPromptInput.get(uid)!);
        awaitingQuizGenPromptInput.delete(uid);
      }
      return next();
    }

    if (!awaitingQuizGenPromptInput.has(uid)) return next();

    if (ctx.chat?.type !== "private") {
      clearTimeout(awaitingQuizGenPromptInput.get(uid)!);
      awaitingQuizGenPromptInput.delete(uid);
      return next();
    }

    clearTimeout(awaitingQuizGenPromptInput.get(uid)!);
    awaitingQuizGenPromptInput.delete(uid);

    const adminOk = await isClubGroupAdmin(ctx.telegram, env, uid);
    if (!adminOk) {
      await ctx.reply("Нужны права администратора в тестовой или основной группе клуба.");
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      await ctx.reply("Пустой текст — сброс.");
      return;
    }

    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { quizGenerationPromptAppend: trimmed.slice(0, 3500) },
    });
    await ctx.reply(
      "Указания к подсказке для нейросети при генерации викторин сохранены (не больше 3500 символов). Посмотреть: /quiz_prompt. Материал урока: /quiz content. Запуск по сохранённому тексту: /quiz.",
    );
  });
}

/**
 * /quiz — личка + админ: серия ИИ-квизов строго по сохранённому материалу.
 * /quiz content [N] [мин] — затем материал: только сохранение в БД и ответ «записано». /quiz 2 content 2 1 — режим 2, запуск по сохранённому материалу без ввода текста.
 * Старые имена /question* остаются псевдонимами.
 */
export function registerQuizModule(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  registerQuizPollAnswers(bot, prisma);

  async function handleMainQuizCommand(ctx: Context, commandName: "quiz" | "question"): Promise<void> {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;

    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return;

    const pq = parseQuizCommandTail(commandTailFromMessageText(msg.text, commandName));

    if (pq.mode != null) {
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { quizGenerationFormat: pq.mode },
      });
    }

    if (pq.batchCountOverride != null && pq.batchIntervalOverride != null) {
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: {
          quizBatchLastCount: pq.batchCountOverride,
          quizBatchLastIntervalMinutes: pq.batchIntervalOverride,
        },
      });
    }

    const rest = pq.restAfterMode;
    const first = rest.split(/\s+/)[0]?.toLowerCase() ?? "";

    if (first === "content") {
      const args = parseQuestionContentPayload(rest);
      const mode = pq.mode;

      if (mode != null) {
        const cfg0 = await prisma.contentConfig.findUnique({ where: { id: 1 } });
        const saved0 = cfg0?.lastQuizContentMaterial?.trim() ?? "";

        if (!hasQuizContentNumericBatchArgs(rest)) {
          if (pq.useWeekWords) {
            const wm = await weekWordsQuizMaterial(prisma);
            if (!wm) {
              await ctx.reply("Суффикс **words**: списка из 10 слов нет — сначала сохраните урок и выполните /week_words.");
              return;
            }
            const count = cfg0?.quizBatchLastCount ?? 1;
            const intervalMin = cfg0?.quizBatchLastIntervalMinutes ?? 0;
            await runMaterialQuizSeriesForAdmin(ctx, prisma, env, aiKeys, wm, count, intervalMin, "week_words");
            return;
          }

          if (saved0.length < 20) {
            await ctx.reply(
              "Материала урока в базе пока нет. Сначала сохраните текст: /lesson_material или /quiz content (для серии можно с N M) — бот попросит следующим сообщением прислать материал и ответит, что запись прошла (без запуска ИИ). Потом: /quiz 2 content 2 1 или /quiz.",
            );
            return;
          }

          const count = cfg0?.quizBatchLastCount ?? 1;
          const intervalMin = cfg0?.quizBatchLastIntervalMinutes ?? 0;
          await runMaterialQuizSeriesForAdmin(ctx, prisma, env, aiKeys, saved0, count, intervalMin, "lesson");
          return;
        }

        await prisma.contentConfig.update({
          where: { id: 1 },
          data: {
            quizBatchLastCount: args.count,
            quizBatchLastIntervalMinutes: args.intervalMin,
          },
        });

        if (saved0.length < 20 && !pq.useWeekWords) {
          await ctx.reply(
            "Режим и параметры серии сохранены, но текста урока в базе нет. Сохраните материал: /quiz content N M (без цифры режима в начале), затем одним сообщением — текст урока; бот только сохранит.",
          );
          return;
        }

        const lex = pq.useWeekWords ? "week_words" : ("lesson" as const);
        const wm = pq.useWeekWords ? await weekWordsQuizMaterial(prisma) : null;
        if (pq.useWeekWords && !wm) {
          await ctx.reply("Нет списка из 10 слов — выполните /week_words после учебного текста.");
          return;
        }
        const material = pq.useWeekWords && wm ? wm : saved0;
        await runMaterialQuizSeriesForAdmin(ctx, prisma, env, aiKeys, material, args.count, args.intervalMin, lex);
        return;
      }

      beginQuestionContentWait(ctx, args);
      return;
    }

    if (rest.length > 0) {
      await ctx.reply(
        "Справка по командам (только личное переписывание с ботом):\n" +
          "/week_words — список из 10 слов из учебного материала (армянский — транскрипция — русский); для недели викторин\n" +
          "/week_words_show / /week_words_clear — показать или сбросить список\n" +
          "/quiz … **words** в конце — викторины **только** по десяти словам, не по всему уроку (например /quiz words, /quiz 2 3 5 words, /quiz 2 content 2 1 words)\n" +
          "/quiz_prompt — доп. указания для нейросети при викторинах\n" +
          "/quiz_prompt_begin, /quiz_prompt_clear\n" +
          "/quiz — серия по сохранённому **материалу урока**\n" +
          "/quiz 1 | /quiz 2 | /quiz 3 — режим генерации (сохраняется)\n" +
          "/lesson_material, /quiz content [N M] — сохранение текста урока\n" +
          "/quiz_content — просмотр/замена материала\n" +
          "/quiz 2 content 2 1 — режим и серия по сохранённому материалу\n" +
          "/quiz_batch N M — число викторин и пауза (суффикс **words** — подсказка для серии по списку недели)\n" +
          "/quiz_content_cancel — отменить ожидание и серию\n\n" +
          "Команды /question … без изменений (как /quiz …).",
      );
      return;
    }

    if (pq.mode != null && rest.length === 0 && !pq.useWeekWords) {
      await ctx.reply(
        `${describeQuizMode(pq.mode)}\n\n` +
          "Режим сохранён. Запуск по материалу урока: /quiz. По списку 10 слов: /quiz **words**. Материал: /lesson_material или /quiz content.",
      );
      return;
    }

    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const count = pq.batchCountOverride ?? cfg?.quizBatchLastCount ?? 1;
    const intervalMin = pq.batchIntervalOverride ?? cfg?.quizBatchLastIntervalMinutes ?? 0;

    if (pq.useWeekWords) {
      const wm = await weekWordsQuizMaterial(prisma);
      if (!wm) {
        await ctx.reply(
          "Списка из 10 слов ещё нет. Порядок: сохраните урок (/lesson_material), затем /week_words, затем /quiz … **words**.",
        );
        return;
      }
      await runMaterialQuizSeriesForAdmin(ctx, prisma, env, aiKeys, wm, count, intervalMin, "week_words");
      return;
    }

    const saved = cfg?.lastQuizContentMaterial?.trim() ?? "";
    if (saved.length >= 20) {
      await runMaterialQuizSeriesForAdmin(ctx, prisma, env, aiKeys, saved, count, intervalMin, "lesson");
      return;
    }

    await ctx.reply(
      "Нет сохранённого текста урока. Загрузите материал: /lesson_material или /quiz content. Список 10 слов для режима «words»: /week_words.",
    );
  }

  bot.command("quiz", async (ctx) => {
    await handleMainQuizCommand(ctx, "quiz");
  });

  bot.command("question", async (ctx) => {
    await handleMainQuizCommand(ctx, "question");
  });

  async function handleQuizContentAlt(ctx: Context, commandName: "quiz_content" | "question_content"): Promise<void> {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return;
    const tail = commandTailFromMessageText(msg.text, commandName);
    if (!tail.trim()) {
      await beginQuizStoredMaterialReplaceWait(ctx, prisma);
      return;
    }
    const parts = tail.trim().split(/\s+/).filter(Boolean);
    const allNumeric = parts.length > 0 && parts.every((p) => /^\d+$/.test(p));
    if (!allNumeric) {
      await ctx.reply(
        "После /quiz_content: либо ничего — показать материал и заменить следующим сообщением, либо только числа для серии (например /quiz_content 3 5), затем текст материала.",
      );
      return;
    }
    const args = parseQuestionContentAltPayload(tail);
    beginQuestionContentWait(ctx, args);
  }

  bot.command("quiz_content", async (ctx) => {
    await handleQuizContentAlt(ctx, "quiz_content");
  });

  bot.command("question_content", async (ctx) => {
    await handleQuizContentAlt(ctx, "question_content");
  });

  async function handleContentCancel(ctx: Context): Promise<void> {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const uid = ctx.from?.id;
    if (uid != null) {
      cancelQuestionContentWait(uid);
      cancelAwaitingQuizMaterialReplaceOnly(uid);
      cancelScheduledQuizzesByUser(uid);
    }
    await ctx.reply(
      "Ожидание ввода материала сброшено. Запланированные посты серии отменены (уже доставленные в Telegram остаются).",
    );
  }

  bot.command("quiz_content_cancel", handleContentCancel);
  bot.command("question_content_cancel", handleContentCancel);

  /** Только N и интервал; суффикс **words** в конце — напоминание, что счётчик относится к серии со словом /quiz … words */
  async function handleQuizBatch(ctx: Context, commandName: "quiz_batch" | "question_batch"): Promise<void> {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;

    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return;
    let t = commandTailFromMessageText(msg.text, commandName).trim();
    const weekCue = /\swords$/i.test(t);
    t = t.replace(/\swords$/i, "").trim();

    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const materialLen = cfg?.lastQuizContentMaterial?.trim().length ?? 0;
    const hasWeekList = !!(await weekWordsQuizMaterial(prisma));

    if (!t) {
      const n = cfg?.quizBatchLastCount ?? 1;
      const m = cfg?.quizBatchLastIntervalMinutes ?? 0;
      await ctx.reply(
        `Параметры серии викторин: ${n} вопросов, пауза ${m} мин (0 ≈ несколько секунд).\n` +
          `Материал урока в базе: ${materialLen >= 20 ? `есть (${materialLen} симв.)` : "нет или короткий"}\n` +
          `Список из 10 слов: ${hasWeekList ? "есть (/week_words_show)" : "ещё не задавали (/week_words)"}\n\n` +
          "Задать числа: `/quiz_batch N [M]` — по уроку дальше `/quiz`; с суффиксом **`words`** в конце то же самое для напоминания про `/quiz … words`.",
      );
      return;
    }

    const args = parseQuestionContentAltPayload(t);
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: {
        quizBatchLastCount: args.count,
        quizBatchLastIntervalMinutes: args.intervalMin,
      },
    });

    const tailTip = weekCue
      ? `\nЗапуск **только по 10 словам**: \`/quiz words\` или \`/quiz ${args.count} ${args.intervalMin} words\` (если не меняли счётчик отдельно).`
      : `\nЗапуск по всему уроку: /quiz или /quiz ${args.count} ${args.intervalMin}`;
    await ctx.reply(
      `Сохранено: ${args.count} викторин, пауза ${args.intervalMin} мин между постами. Текст урока не менялся.${tailTip}`,
    );
  }

  bot.command("quiz_batch", async (ctx) => {
    await handleQuizBatch(ctx, "quiz_batch");
  });

  bot.command("question_batch", async (ctx) => {
    await handleQuizBatch(ctx, "question_batch");
  });

  bot.command("quiz_prompt", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const append = cfg?.quizGenerationPromptAppend?.trim() ?? "";
    const preview = !append
      ? "(пусто — используется только базовый промпт)"
      : append.length > 800
        ? `${append.slice(0, 800)}…`
        : append;
    await ctx.reply(
      `Дополнительные указания для нейросети при викторинах по вашему материалу:\n\n${escapeHtmlQuizPrompt(preview)}\n\n` +
        "Изменить: /quiz_prompt_begin (затем одно сообщение с текстом)\n" +
        "Сбросить: /quiz_prompt_clear",
      { parse_mode: "HTML" },
    );
  });

  bot.command("quiz_prompt_begin", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const uid = ctx.from!.id;
    clearCartelWelcomePendingCaptures(uid);
    cancelQuestionContentWait(uid);
    cancelAwaitingQuizMaterialReplaceOnly(uid);
    if (awaitingQuizGenPromptInput.has(uid)) clearTimeout(awaitingQuizGenPromptInput.get(uid)!);
    const t = setTimeout(() => awaitingQuizGenPromptInput.delete(uid), QUIZ_PROMPT_WAIT_MS);
    awaitingQuizGenPromptInput.set(uid, t);
    await ctx.reply(
      "Пришлите одним следующим сообщением, как именно нейросеть должна составлять викторины по вашему материалу " +
        "(тон, сложность, акцент на перевод или грамматику и так далее). Ждать буду до десяти минут. Любая команда с косой черты отменит ожидание.",
    );
  });

  bot.command("quiz_prompt_clear", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { quizGenerationPromptAppend: null },
    });
    await ctx.reply("Дополнительные указания для нейросети при викторинах сброшены.");
  });
}
