import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { agentDebugLog } from "../debugSessionLog.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { syncUserRankCustomTitle } from "./customTitleSync.js";

/**
 * При каждом сообщении в отслеживаемом чате — проверить плашку звания (member tag).
 * Sync не блокирует цепочку middleware (иначе promote/API flood «глушит» ответы бота).
 */
export function registerRankBadgeOnMessageMiddleware(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
): void {
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    if (!msg) return next();

    const chat = ctx.chat;
    if (!chat || chat.type === "private") return next();
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();

    const from = ctx.from;
    if (!from || from.is_bot) return next();

    const chatId = chat.id;
    const chatType = chat.type;
    const userId = from.id;

    void (async () => {
      try {
        const u = await prisma.user.findUnique({
          where: { tgId: BigInt(userId) },
          select: { id: true },
        });
        if (!u) return;

        const sync = await syncUserRankCustomTitle(
          bot.telegram,
          prisma,
          env,
          chatId,
          chatType,
          userId,
        );
        // #region agent log
        agentDebugLog(
          "rankBadgeOnMessage.ts",
          "sync result after message",
          {
            chatId,
            userId,
            ok: sync.ok,
            detail: sync.ok ? sync.detail ?? null : null,
            error: sync.ok ? null : sync.error,
          },
          "E",
          "post-fix",
        );
        // #endregion
        if (!sync.ok) {
          console.error("rankBadgeOnMessage:", chatId, userId, sync.error);
        }
      } catch (e) {
        console.error("rankBadgeOnMessage middleware:", e);
      }
    })();

    return next();
  });
}
