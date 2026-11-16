/**
 * Восстанавливает админки создателю бота и участникам Картеля в чатах званий.
 * Не трогает владельца чата (creator) и админов с can_be_edited=false.
 *
 *   npx dotenv-cli -e ../.env -- tsx scripts/restore-cartel-admins.ts
 */
import { Telegraf } from "telegraf";
import { PrismaClient } from "@prisma/client";
import { env } from "../src/env.js";
import {
  loadCartelIds,
  resolveBotCreatorTelegramUserId,
} from "../src/admin/cartelAuth.js";
import { rankTitleSyncChatIdRefs } from "../src/admin/dramAdjust.js";
import {
  BOT_ADMIN_BADGE_TITLE,
  CARTEL_ADMIN_PROMOTE_RIGHTS,
} from "../src/gamification/customTitleSync.js";
import { telegramRankBadgeFromTitle } from "../src/gamification/ranks.js";

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const bot = new Telegraf(env.botToken);
  const badge = telegramRankBadgeFromTitle(BOT_ADMIN_BADGE_TITLE);
  const ids = new Set<number>();
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator != null) ids.add(creator);
  for (const id of env.cartelTelegramUserIdsFromEnv) ids.add(id);
  for (const id of await loadCartelIds(prisma)) ids.add(id);

  const refs = rankTitleSyncChatIdRefs(env);
  console.log(`[restore-cartel] users=${[...ids].join(",")} chats=${refs.join(",")}`);

  let ok = 0;
  let fail = 0;
  for (const idStr of refs) {
    const chatId = Number(idStr);
    if (!Number.isFinite(chatId)) continue;
    for (const userId of ids) {
      try {
        const member = await bot.telegram.getChatMember(chatId, userId);
        if (member.status === "creator") {
          console.log(`[restore-cartel] skip chat-creator user=${userId} chat=${chatId}`);
          continue;
        }
        if (member.status === "left" || member.status === "kicked") {
          console.warn(`[restore-cartel] not in chat user=${userId} status=${member.status}`);
          fail++;
          continue;
        }
        if (
          member.status === "administrator" &&
          "can_be_edited" in member &&
          member.can_be_edited === false
        ) {
          console.log(
            `[restore-cartel] skip non-editable admin user=${userId} chat=${chatId} (права меняет только владелец чата)`,
          );
          continue;
        }
        await bot.telegram.promoteChatMember(chatId, userId, CARTEL_ADMIN_PROMOTE_RIGHTS);
        try {
          await (
            bot.telegram as unknown as { callApi: (m: string, p: object) => Promise<unknown> }
          ).callApi("promoteChatMember", {
            chat_id: chatId,
            user_id: userId,
            can_manage_tags: true,
          });
        } catch (e) {
          console.warn(`[restore-cartel] can_manage_tags optional fail user=${userId}`);
        }
        try {
          await bot.telegram.setChatAdministratorCustomTitle(chatId, userId, badge);
        } catch (e) {
          console.warn(`[restore-cartel] title failed user=${userId}:`, e);
        }
        // Не вызываем setChatMemberTag("") для админов — в Telegram это может стереть custom_title.
        const after = await bot.telegram.getChatMember(chatId, userId);
        const promote =
          after.status === "administrator" && "can_promote_members" in after
            ? after.can_promote_members
            : null;
        console.log(
          `[restore-cartel] OK user=${userId} chat=${chatId} title=${badge} can_promote=${promote}`,
        );
        ok++;
      } catch (e) {
        fail++;
        console.error(`[restore-cartel] FAIL user=${userId} chat=${chatId}:`, e);
      }
    }
  }

  await prisma.$disconnect();
  console.log(`[restore-cartel] done ok=${ok} fail=${fail}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
