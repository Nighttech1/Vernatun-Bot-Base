/**
 * Снять все «тихие» админки со званиями и выставить серые member tags.
 * Картель/создатель не трогаем. Затем восстановить админки Картеля.
 *
 *   npx dotenv-cli -e ../.env -- tsx scripts/demote-silent-rank-admins-now.ts
 */
import { Telegraf } from "telegraf";
import { PrismaClient } from "@prisma/client";
import { env } from "../src/env.js";
import { loadCartelIds, resolveBotCreatorTelegramUserId } from "../src/admin/cartelAuth.js";
import { rankTitleSyncChatIdRefs } from "../src/admin/dramAdjust.js";
import {
  isSilentRankBadgeAdmin,
  syncUserRankCustomTitle,
} from "../src/gamification/customTitleSync.js";

const DEMOTE_ALL_FALSE = {
  is_anonymous: false,
  can_manage_chat: false,
  can_post_messages: false,
  can_edit_messages: false,
  can_delete_messages: false,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_manage_topics: false,
} as const;

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const prisma = new PrismaClient();
  const bot = new Telegraf(env.botToken);
  const protectedIds = new Set<number>();
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator != null) protectedIds.add(creator);
  for (const id of env.cartelTelegramUserIdsFromEnv) protectedIds.add(id);
  for (const id of await loadCartelIds(prisma)) protectedIds.add(id);

  const me = await bot.telegram.getMe();
  protectedIds.add(me.id);

  let demoted = 0;
  for (const idStr of rankTitleSyncChatIdRefs(env)) {
    const chatId = Number(idStr);
    if (!Number.isFinite(chatId)) continue;
    const chat = await bot.telegram.getChat(idStr);
    console.log(`[demote-now] chat=${chatId}`);
    for (let round = 0; round < 8; round++) {
      const admins = await bot.telegram.getChatAdministrators(chatId);
      let n = 0;
      for (const a of admins) {
        if (a.status === "creator" || protectedIds.has(a.user.id) || a.user.is_bot) continue;
        if (!isSilentRankBadgeAdmin(a)) continue;
        try {
          await bot.telegram.promoteChatMember(chatId, a.user.id, DEMOTE_ALL_FALSE);
          demoted++;
          n++;
          console.log(`[demote-now] demoted ${a.user.id} title=${"custom_title" in a ? a.custom_title : ""}`);
          await syncUserRankCustomTitle(bot.telegram, prisma, env, chatId, chat.type, a.user.id);
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          const m = /retry after (\d+)/i.exec(msg);
          if (m) {
            const wait = (Number(m[1]) + 2) * 1000;
            console.warn(`[demote-now] flood wait ${wait}ms for ${a.user.id}`);
            await delay(wait);
            try {
              await bot.telegram.promoteChatMember(chatId, a.user.id, DEMOTE_ALL_FALSE);
              demoted++;
              n++;
              console.log(`[demote-now] demoted-retry ${a.user.id}`);
              await syncUserRankCustomTitle(bot.telegram, prisma, env, chatId, chat.type, a.user.id);
            } catch (e2) {
              console.error(`[demote-now] fail-retry ${a.user.id}`, e2);
            }
          } else {
            console.error(`[demote-now] fail ${a.user.id}`, e);
          }
        }
        await delay(1200);
      }
      if (n === 0) break;
    }
  }

  await prisma.contentConfig.upsert({
    where: { id: 1 },
    create: { id: 1, rankBadgeAdminCleanupDone: true },
    update: { rankBadgeAdminCleanupDone: true },
  });

  console.log(`[demote-now] done demoted=${demoted}`);
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
