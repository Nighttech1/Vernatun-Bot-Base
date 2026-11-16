import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { syncUserRankCustomTitle } from "./customTitleSync.js";

/**
 * После начисления драм в квизе нет chat_id — ставим pending и догоняем подпись при следующем сообщении в группе.
 */
export function registerPendingRankTitleSyncMiddleware(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    const from = ctx.from;
    if (!chat || chat.type === "private" || !from || from.is_bot || !(await isTrackedChatAsync(chat.id, env, prisma))) {
      return next();
    }

    try {
      const u = await prisma.user.findUnique({
        where: { tgId: BigInt(from.id) },
        select: { id: true, pendingRankTitleSync: true },
      });
      if (u?.pendingRankTitleSync) {
        const sync = await syncUserRankCustomTitle(bot.telegram, prisma, env, chat.id, chat.type, from.id);
        if (sync.ok) {
          await prisma.user.update({
            where: { id: u.id },
            data: { pendingRankTitleSync: false },
          });
        }
      }
    } catch (e) {
      console.error("pendingRankTitleSync:", e);
    }

    return next();
  });
}
