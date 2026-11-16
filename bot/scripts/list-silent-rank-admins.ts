/**
 * Оставшиеся «тихие» админы под звания + проверка can_manage_tags у бота.
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { isSilentRankBadgeAdmin } from "../src/gamification/customTitleSync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const chatId = process.argv[2] ?? env.mainChatId;
if (!chatId) {
  console.error("Usage: tsx scripts/list-silent-rank-admins.ts [chatId]");
  process.exit(1);
}

const bot = new Telegraf(env.botToken);

async function main(): Promise<void> {
  const me = await bot.telegram.getMe();
  const botMember = await bot.telegram.getChatMember(chatId, me.id);
  const admins = await bot.telegram.getChatAdministrators(chatId);
  const silent = admins.filter((a) => isSilentRankBadgeAdmin(a));
  console.log(
    JSON.stringify(
      {
        chatId,
        bot: {
          status: botMember.status,
          can_manage_tags:
            botMember.status === "administrator" && "can_manage_tags" in botMember
              ? (botMember as { can_manage_tags?: boolean }).can_manage_tags
              : null,
          can_pin_messages:
            botMember.status === "administrator" && "can_pin_messages" in botMember
              ? botMember.can_pin_messages
              : null,
        },
        adminCount: admins.length,
        silentRankBadgeCount: silent.length,
        silent: silent.map((a) => ({
          id: a.user.id,
          username: a.user.username,
          title: "custom_title" in a ? a.custom_title : null,
        })),
      },
      null,
      2,
    ),
  );
}

void main().finally(() => process.exit(0));
