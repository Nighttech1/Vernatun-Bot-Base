/**
 * Принудительная синхронизация нативной плашки звания (setChatMemberTag).
 * Запуск: npx dotenv-cli -e ../.env -- tsx scripts/force-rank-title-sync.ts <tgId>
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { prisma } from "../src/db.js";
import { rankTitleSyncChatIdRefs, syncRankTitleInTrackedChats } from "../src/admin/dramAdjust.js";
import { rankRowForDrams } from "../src/gamification/ranks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const tgIdRaw = process.argv[2];
if (!tgIdRaw || !/^\d+$/.test(tgIdRaw)) {
  console.error("Usage: tsx scripts/force-rank-title-sync.ts <telegramUserId>");
  process.exit(1);
}
const targetId = Number(tgIdRaw);
const bot = new Telegraf(env.botToken);

async function main(): Promise<void> {
  const u = await prisma.user.findUnique({ where: { tgId: BigInt(targetId) } });
  if (!u) {
    console.error("User not in DB:", targetId);
    process.exit(1);
  }

  const refs = rankTitleSyncChatIdRefs(env);
  const lines = await syncRankTitleInTrackedChats(bot.telegram, prisma, env, targetId);

  await prisma.user.update({
    where: { id: u.id },
    data: { pendingRankTitleSync: false, level: rankRowForDrams(u.xp).tier },
  });

  const mainRef = refs.find((r) => r === env.mainChatId) ?? refs[0];
  const member = mainRef
    ? await bot.telegram.getChatMember(mainRef, targetId).catch(() => null)
    : null;

  console.log(
    JSON.stringify(
      {
        ok: lines.every((l) => !l.includes("ошибка")),
        targetId,
        xp: u.xp,
        rank: rankRowForDrams(u.xp).title,
        syncLines: lines,
        mainChatMemberTag:
          member && "tag" in member ? (member as { tag?: string }).tag ?? null : null,
        mainChatStatus: member?.status ?? null,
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
