import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";

function display(u: { username: string | null; displayName: string | null; tgId: bigint }): string {
  if (u.username?.trim()) return `@${u.username.trim()}`;
  if (u.displayName?.trim()) return u.displayName.trim();
  return `id:${u.tgId}`;
}

export function registerTopCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("top", async (ctx) => {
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

    const [rowsXp, rowsK] = await Promise.all([
      prisma.user.findMany({
        orderBy: { xp: "desc" },
        take: 10,
        select: { username: true, displayName: true, tgId: true, xp: true },
      }),
      prisma.user.findMany({
        orderBy: { karma: "desc" },
        take: 10,
        select: { username: true, displayName: true, tgId: true, karma: true },
      }),
    ]);

    const linesXp = rowsXp.map((u, i) => `${i + 1}. ${display(u)} — ${u.xp}`);
    const linesK = rowsK.map((u, i) => `${i + 1}. ${display(u)} — ${u.karma}`);

    await ctx.reply(
      `🏆 Топ-10 по драмам\n${linesXp.length ? linesXp.join("\n") : "— пока никого в базе —"}\n\n` +
        `💜 Топ-10 по джану\n${linesK.length ? linesK.join("\n") : "— пока никого в базе —"}`,
    );
  });
}
