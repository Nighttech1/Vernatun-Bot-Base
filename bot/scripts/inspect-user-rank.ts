/**
 * Диагностика звания пользователя + синхронизация подписи (одноразовый инструмент).
 * Запуск: npx dotenv-cli -e ../.env -- tsx scripts/inspect-user-rank.ts <tgId> [--fix-tier N]
 */
import { config as loadEnv } from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { prisma } from "../src/db.js";
import { rankTitleSyncChatIdRefs, syncRankTitleInTrackedChats } from "../src/admin/dramAdjust.js";
import { rankRowForTier, rankTierFromDrams } from "../src/gamification/ranks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
loadEnv({ path: path.resolve(__dirname, "..", "..", ".env") });

const tgIdRaw = process.argv[2];
const fixTierArg = process.argv.find((a) => a.startsWith("--fix-tier="));
const fixTier = fixTierArg ? Number(fixTierArg.split("=")[1]) : null;

if (!tgIdRaw || !/^\d+$/.test(tgIdRaw)) {
  console.error("Usage: tsx scripts/inspect-user-rank.ts <telegramUserId> [--fix-tier=6]");
  process.exit(1);
}

const tgId = Number(tgIdRaw);
const bot = new Telegraf(env.botToken);

async function main(): Promise<void> {
  const u = await prisma.user.findUnique({ where: { tgId: BigInt(tgId) } });
  if (!u) {
    console.log(JSON.stringify({ ok: false, error: "user_not_in_db", tgId }, null, 2));
    process.exit(1);
  }

  const tier = rankTierFromDrams(u.xp);
  const row = rankRowForTier(tier);
  const refs = rankTitleSyncChatIdRefs(env);

  const memberChecks: Array<Record<string, unknown>> = [];
  for (const idStr of refs) {
    try {
      const m = await bot.telegram.getChatMember(idStr, tgId);
      memberChecks.push({
        chatId: idStr,
        status: m.status,
        customTitle: "custom_title" in m ? m.custom_title ?? null : null,
        memberTag: "tag" in m ? (m as { tag?: string }).tag ?? null : null,
      });
    } catch (e) {
      memberChecks.push({
        chatId: idStr,
        error: e instanceof Error ? e.message : String(e),
      });
    }
  }

  let fixApplied: Record<string, unknown> | null = null;
  if (fixTier != null && Number.isFinite(fixTier) && fixTier >= 1 && fixTier <= 30) {
    const targetRow = rankRowForTier(fixTier);
    await prisma.user.update({
      where: { id: u.id },
      data: {
        xp: targetRow.minDrams,
        level: fixTier,
        pendingRankTitleSync: false,
      },
    });
    const syncLines = await syncRankTitleInTrackedChats(bot.telegram, prisma, env, tgId);
    fixApplied = {
      xp: targetRow.minDrams,
      tier: fixTier,
      title: targetRow.title,
      syncLines,
    };
  }

  const u2 = await prisma.user.findUnique({ where: { tgId: BigInt(tgId) } });
  console.log(
    JSON.stringify(
      {
        ok: true,
        tgId,
        username: u.username,
        displayName: u.displayName,
        disableCustomRankTitles: env.disableCustomRankTitles,
        rankTitleChats: refs,
        before: {
          xp: u.xp,
          level: u.level,
          tier,
          title: row.title,
          pendingRankTitleSync: u.pendingRankTitleSync,
        },
        after: u2
          ? {
              xp: u2.xp,
              level: u2.level,
              tier: rankTierFromDrams(u2.xp),
              title: rankRowForTier(rankTierFromDrams(u2.xp)).title,
              pendingRankTitleSync: u2.pendingRankTitleSync,
            }
          : null,
        memberChecks,
        fixApplied,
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
