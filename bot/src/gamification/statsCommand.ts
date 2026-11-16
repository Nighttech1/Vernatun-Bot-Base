import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { formatProgressBar, rankProgressFraction } from "./ranks.js";

/**
 * Часть 12: /stats — карточка с званием, драмами и прогресс-баром к следующему уровню.
 */
export function registerStatsCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("stats", async (ctx) => {
    const chat = ctx.chat;
    if (chat && chat.type !== "private" && !(await isTrackedChatAsync(chat.id, env, prisma))) {
      await ctx
        .reply(
          "Бот сейчас не обслуживает этот чат: для групп включён режим /bot_listen (обрабатывается только тестовый или только основной чат).\n\n" +
            "Участники Картеля: в личке с ботом выполните /bot_listen и переключите на «оба» или на нужный чат.",
        )
        .catch(() => {});
      return;
    }
    const from = ctx.from;
    if (!from || from.is_bot) return;

    const u = await prisma.user.findUnique({
      where: { tgId: BigInt(from.id) },
    });
    if (!u) {
      await ctx.reply(
        "Профиль ещё не создан. Напишите сообщение в клубном чате — затем снова /stats.",
      );
      return;
    }

    const name = from.username ? `@${from.username}` : u.displayName || from.first_name || "Участник";
    const { current, next, fraction } = rankProgressFraction(u.xp);

    let progressLine: string;
    if (!next) {
      progressLine = `${formatProgressBar(1)}\nМаксимальное звание достигнуто.`;
    } else {
      const need = next.minDrams - u.xp;
      progressLine =
        `${formatProgressBar(fraction)}\n` +
        `До «${next.title}»: ещё ${need} драм (порог ${next.minDrams}).`;
    }

    await ctx.reply(
      `📊 ${name}\n\n` +
        `${current.category}\n` +
        `Звание: ${current.title}\n` +
        `Уровень: ${current.tier} / 30\n` +
        `Драмы: ${u.xp}\n\n` +
        progressLine +
        `\n\nТоп: /top`,
    );
  });
}
