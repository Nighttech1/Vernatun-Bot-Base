/**
 * Диагностика member tag для пользователя.
 * ВАЖНО: не вызывать getUpdates — это убивает polling продакшен-бота (409 Conflict).
 * npx dotenv-cli -e ../.env -- tsx scripts/diagnose-member-tag-display.ts <tgId>
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { readMemberTag } from "../src/gamification/customTitleSync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const tgId = Number(process.argv[2]);
const mainChatId = env.mainChatId;
if (!mainChatId || !Number.isFinite(tgId)) {
  console.error("Usage: tsx scripts/diagnose-member-tag-display.ts <tgId>");
  process.exit(1);
}

const bot = new Telegraf(env.botToken);

async function main(): Promise<void> {
  const me = await bot.telegram.getMe();
  const botMember = await bot.telegram.getChatMember(mainChatId, me.id);
  const userMember = await bot.telegram.getChatMember(mainChatId, tgId);
  const chat = await bot.telegram.getChat(mainChatId);

  console.log(
    JSON.stringify(
      {
        chatId: mainChatId,
        isForum: "is_forum" in chat ? chat.is_forum : null,
        botCanManageTags:
          botMember.status === "administrator" && "can_manage_tags" in botMember
            ? (botMember as { can_manage_tags?: boolean }).can_manage_tags
            : null,
        user: {
          status: userMember.status,
          customTitle: "custom_title" in userMember ? userMember.custom_title : null,
          memberTag: readMemberTag(userMember),
        },
        note: "getUpdates removed — use live UI / getChatMember only (avoids 409 vs production polling)",
      },
      null,
      2,
    ),
  );
}

void main().finally(() => process.exit(0));
