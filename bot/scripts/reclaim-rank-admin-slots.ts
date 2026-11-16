/**
 * Освобождает слоты админов: снимает «тихую» админку со званием у тех, кто уже вышел из чата.
 * Запуск: npx dotenv-cli -e ../.env -- tsx scripts/reclaim-rank-admin-slots.ts <chatId>
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import type { ChatMember } from "telegraf/types";
import { env } from "../src/env.js";
import { RANKS } from "../src/gamification/ranks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const chatId = process.argv[2];
if (!chatId) {
  console.error("Usage: tsx scripts/reclaim-rank-admin-slots.ts <chatId>");
  process.exit(1);
}

const bot = new Telegraf(env.botToken);
const rankTitles = new Set(RANKS.map((r) => r.title));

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

function isSilentRankBadgeAdmin(m: ChatMember): boolean {
  if (m.status !== "administrator" || m.user.is_bot) return false;
  if (m.can_promote_members) return false;
  if (!m.can_invite_users) return false;
  const title = m.custom_title?.trim() ?? "";
  return title.length === 0 || rankTitles.has(title);
}

async function main(): Promise<void> {
  const admins = await bot.telegram.getChatAdministrators(chatId);
  const reclaimed: Array<Record<string, unknown>> = [];
  const skipped: Array<Record<string, unknown>> = [];

  for (const a of admins) {
    if (!isSilentRankBadgeAdmin(a)) {
      skipped.push({ id: a.user.id, reason: "not_silent_rank_badge", status: a.status });
      continue;
    }
    try {
      const live = await bot.telegram.getChatMember(chatId, a.user.id);
      if (live.status === "left" || live.status === "kicked") {
        await bot.telegram.promoteChatMember(Number(chatId), a.user.id, DEMOTE_ALL_FALSE);
        reclaimed.push({
          id: a.user.id,
          username: a.user.username,
          name: a.user.first_name,
          wasTitle: "custom_title" in a ? a.custom_title : null,
          liveStatus: live.status,
        });
      } else {
        skipped.push({
          id: a.user.id,
          username: a.user.username,
          liveStatus: live.status,
          title: "custom_title" in a ? a.custom_title : null,
        });
      }
    } catch (e) {
      skipped.push({
        id: a.user.id,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  const after = await bot.telegram.getChatAdministrators(chatId);
  console.log(
    JSON.stringify(
      {
        chatId,
        before: admins.length,
        after: after.length,
        reclaimed,
        skippedCount: skipped.length,
      },
      null,
      2,
    ),
  );
}

void main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => process.exit(0));
