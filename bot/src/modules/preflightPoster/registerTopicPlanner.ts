import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import { requirePrivateCartelMember } from "../../admin/cartelAuth.js";
import { chunkTelegramText } from "../shared/telegramLongCaption.js";
import { fillMeetingTopics, replaceMeetingTopic, type TopicPlannerOptions } from "./topicPlanner.js";

/** Private admin commands; Google writes and model work run outside the update handler. */
export function registerTopicPlanner(bot: Telegraf, prisma: PrismaClient, env: EnvShape, options: TopicPlannerOptions = {}): void {
  const running = new Set<number>();
  const start = async (uid: number, task: () => Promise<string>) => {
    if (running.has(uid)) { await bot.telegram.sendMessage(uid, "Предыдущее изменение тем ещё выполняется. Дождитесь результата."); return; }
    running.add(uid);
    try {
      await bot.telegram.sendMessage(uid, "✍️ Проверяю таблицу и готовлю изменения тем. Анонсы эта команда не публикует.");
    } catch { running.delete(uid); return; }
    void (async () => {
      try { for (const part of chunkTelegramText(await task())) await bot.telegram.sendMessage(uid, part); }
      catch (error) { await bot.telegram.sendMessage(uid, error instanceof Error ? error.message : "Не удалось изменить темы. Проверьте таблицу.").catch(() => {}); }
      finally { running.delete(uid); }
    })();
  };
  bot.command("topics_fill", async ctx => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const rest = ctx.message.text.replace(/^\/topics_fill(?:@\S+)?\s*/i, "").trim();
    if (rest && !/^20\d{2}-\d{2}-\d{2}$/.test(rest)) { await ctx.reply("Формат: /topics_fill 2026-12-31. Без даты — до конца 2026 года."); return; }
    await start(ctx.from.id, async () => {
      const report = await fillMeetingTopics(rest || "2026-12-31", options);
      return report.rows.length ? `✅ Добавлено встреч: ${report.written}. Уже заполненные даты пропущены: ${report.skipped}.\n\n${report.rows.map(row => `${row.date} ${row.time} — ${row.topic}`).join("\n")}\n\nСубботние адреса оставлены пустыми. Статусы и прежние строки сохранены.`
        : "✅ Все даты этого периода уже есть в таблице. Новые темы не генерировались, строки не менялись.";
    });
  });
  bot.command("topic_set", async ctx => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const rest = ctx.message.text.replace(/^\/topic_set(?:@\S+)?\s*/i, "").trim();
    const match = rest.match(/^(20\d{2}-\d{2}-\d{2})\s*\|\s*(.+)$/);
    if (!match) { await ctx.reply("Формат: /topic_set 2026-11-10 | Цена чужого одобрения"); return; }
    await start(ctx.from.id, async () => {
      await replaceMeetingTopic(match[1], match[2].trim(), options);
      return `✅ Тема на ${match[1]}: ${match[2].trim()}\nИзменена только тема. Дата, время, место, примечание и статус сохранены. Анонс не публиковался.`;
    });
  });
}
