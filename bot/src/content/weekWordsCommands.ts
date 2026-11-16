import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { requirePrivateClubAdmin } from "../admin/privateAuth.js";
import { extractTenWeekWordsFromMaterial } from "./weekWordsExtract.js";
import {
  formatWeekWordsTelegram,
  parseWeekWordsListJson,
  type WeekWordEntry,
} from "./weekWordsTypes.js";

async function fetchSavedEntries(prisma: PrismaClient): Promise<WeekWordEntry[] | null> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { weekWordsListJson: true },
  });
  return parseWeekWordsListJson(row?.weekWordsListJson ?? null);
}

/**
 * Список 10 слов недели из учебного материала (без картинок). Для квизов: суффикс «words».
 */
export function registerWeekWordsCommands(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.command("week_words_show", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const entries = await fetchSavedEntries(prisma);
    if (!entries?.length) {
      await ctx.reply(
        "Список ещё не готов. Сгенерируйте из сохранённого урока: /week_words (нужен текст в базе после /lesson_material или /quiz content).",
      );
      return;
    }
    await ctx.reply("📚 Слова недели (квизы с «words» в конце команды только по этим словам):\n\n" + formatWeekWordsTelegram(entries));
  });

  bot.command("week_words_clear", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { weekWordsListJson: Prisma.DbNull },
    });
    await ctx.reply("Список «10 слов недели» удалён из базы. Задать заново: /week_words после учебного текста.");
  });

  bot.command("week_words", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;

    const cfg = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { lastQuizContentMaterial: true },
    });
    const material = cfg?.lastQuizContentMaterial?.trim() ?? "";
    if (material.length < 20) {
      await ctx.reply(
        "Нет сохранённого учебного материала или текст слишком короткий. Сначала: /lesson_material или /quiz content — пришлите текст урока одним сообщением, затем снова /week_words.",
      );
      return;
    }

    await ctx.reply("Подбираю 10 слов и транскрипции через нейросеть…");

    const r = await extractTenWeekWordsFromMaterial(aiKeys, material);
    if (!r.ok) {
      await ctx.reply(`Не получилось: ${r.error}`);
      return;
    }

    await prisma.contentConfig.update({
      where: { id: 1 },
      data: {
        weekWordsListJson: r.entries as unknown as Prisma.InputJsonValue,
      },
    });

    const body = formatWeekWordsTelegram(r.entries);
    await ctx.reply(
      "📚 Неделя: 10 слов (копируйте при необходимости):\n\n" +
        body +
        "\n\nВикторины только по этим словам: добавьте words в конец — /quiz words, /quiz 2 3 5 words, /question_1 words … Показать снова: /week_words_show. Очистить: /week_words_clear.",
    );
  });
}
