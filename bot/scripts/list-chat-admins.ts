/**
 * Список администраторов чата (диагностика ADMINS_TOO_MUCH).
 * Запуск: npx dotenv-cli -e ../.env -- tsx scripts/list-chat-admins.ts <chatId>
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const chatId = process.argv[2];
if (!chatId) {
  console.error("Usage: tsx scripts/list-chat-admins.ts <chatId>");
  process.exit(1);
}

const bot = new Telegraf(env.botToken);

async function main(): Promise<void> {
  const admins = await bot.telegram.getChatAdministrators(chatId);
  const rows = admins.map((m) => ({
    id: m.user.id,
    username: m.user.username ?? null,
    name: [m.user.first_name, m.user.last_name].filter(Boolean).join(" "),
    status: m.status,
    customTitle: "custom_title" in m ? m.custom_title ?? null : null,
    canInvite: "can_invite_users" in m ? m.can_invite_users : null,
    canPromote: "can_promote_members" in m ? m.can_promote_members : null,
    isBot: m.user.is_bot,
  }));
  console.log(JSON.stringify({ chatId, count: rows.length, admins: rows }, null, 2));
}

void main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => process.exit(0));
