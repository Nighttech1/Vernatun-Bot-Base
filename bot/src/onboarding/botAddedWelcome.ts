import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";
import { resolveClubWelcomePlainText } from "../welcomeResolve.js";

/**
 * При добавлении бота в отслеживаемую группу — текст из файла «Start message about bot» в корне репозитория.
 */
export function registerBotAddedToChatWelcome(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
): void {
  bot.on("my_chat_member", async (ctx, next) => {
    const u = ctx.myChatMember;
    if (!u) return next();

    const me = await ctx.telegram.getMe();
    if (u.new_chat_member.user.id !== me.id) return next();

    const chat = u.chat;
    if (chat.type !== "group" && chat.type !== "supergroup") return next();

    const oldSt = u.old_chat_member.status;
    const newSt = u.new_chat_member.status;
    const wasActive =
      oldSt === "member" || oldSt === "administrator" || oldSt === "creator" || oldSt === "restricted";
    const nowActive =
      newSt === "member" || newSt === "administrator" || newSt === "creator" || newSt === "restricted";
    if (!nowActive || wasActive) return next();

    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();

    const text = await resolveClubWelcomePlainText(prisma);
    try {
      await ctx.telegram.sendMessage(chat.id, text, postThreadOptsForChat(String(chat.id), env));
    } catch (e) {
      console.error("botAddedToChat welcome:", e);
    }
    return next();
  });
}
