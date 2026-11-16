/**
 * Массовая выдача member tag всем из БД с xp > 0, кто в основном чате.
 * Запуск: npx dotenv-cli -e ../.env -- tsx scripts/bulk-sync-member-tags.ts [--min-xp=1]
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { prisma } from "../src/db.js";
import { syncUserRankCustomTitle } from "../src/gamification/customTitleSync.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const minXpArg = process.argv.find((a) => a.startsWith("--min-xp="));
const minXp = minXpArg ? Number(minXpArg.split("=")[1]) : 1;

const bot = new Telegraf(env.botToken);
const mainChatId = env.mainChatId;
if (!mainChatId) {
  console.error("MAIN_CHAT_ID not set");
  process.exit(1);
}

const DELAY_MS = 1100;

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function main(): Promise<void> {
  const chat = await bot.telegram.getChat(mainChatId);
  const chatId = Number(mainChatId);
  const users = await prisma.user.findMany({
    where: { xp: { gt: minXp - 1 } },
    select: { tgId: true, xp: true, username: true },
    orderBy: { xp: "desc" },
  });

  let inChat = 0;
  let tagsSet = 0;
  let already = 0;
  let skipped = 0;
  let errors = 0;

  for (const u of users) {
    const uid = Number(u.tgId);
    if (!Number.isFinite(uid) || uid <= 0) continue;

    try {
      const m = await bot.telegram.getChatMember(mainChatId, uid);
      const ok =
        m.status === "member" ||
        m.status === "administrator" ||
        (m.status === "restricted" && "is_member" in m && m.is_member === true);
      if (!ok) {
        skipped++;
        continue;
      }
      inChat++;

      const r = await syncUserRankCustomTitle(bot.telegram, prisma, env, chatId, chat.type, uid);
      if (!r.ok) {
        errors++;
        console.error(`user ${uid}:`, r.error);
      } else if (r.detail === "плашка звания выставлена" || r.detail === "подпись админа (картель) обновлена") {
        tagsSet++;
      } else if (r.detail === "плашка уже актуальна" || r.detail === "подпись админа (картель) уже актуальна") {
        already++;
      } else {
        skipped++;
      }
    } catch (e) {
      errors++;
      console.error(`user ${uid}:`, e instanceof Error ? e.message : e);
    }
    await delay(DELAY_MS);
  }

  console.log(
    JSON.stringify(
      {
        ok: errors === 0,
        mainChatId,
        minXp,
        usersInDb: users.length,
        inChat,
        tagsSet,
        already,
        skipped,
        errors,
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
  .finally(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
