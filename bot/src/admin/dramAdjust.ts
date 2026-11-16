import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateCreator } from "./cartelAuth.js";
import { syncUserRankCustomTitle } from "../gamification/customTitleSync.js";
import { rankRowForDrams, rankTierFromDrams } from "../gamification/ranks.js";

/** Защита от опечаток: одним вызовом не больше по модулю. */
const MAX_ABS_DELTA = 500_000;

/** Все chat_id, куда синхронизируем плашку звания (TEST, MAIN, RANK_TITLE_SYNC_CHAT_IDS). */
export function rankTitleSyncChatIdRefs(env: EnvShape): string[] {
  return [
    ...new Set([env.testChatId, env.mainChatId, ...env.rankTitleSyncExtraChatIds].filter(Boolean)),
  ];
}

function parseAdjustArgs(text: string): { targetId: number; delta: number } | { error: string } {
  const parts = text.trim().split(/\s+/).slice(1);
  if (parts.length < 2) {
    return {
      error:
        "Укажите числовой Telegram ID пользователя и изменение драм.\n" +
        "Пример: /adjust_drams 123456789 500 — добавить 500\n" +
        "Пример: /adjust_drams 123456789 -200 — убрать 200\n\n" +
        "Числовой идентификатор можно посмотреть у специальных ботов в Telegram (не путайте его с именем вида @никнейм).",
    };
  }
  const idRaw = parts[0]!;
  const deltaRaw = parts[1]!;
  const targetId = Number(idRaw);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) {
    return { error: "Первый аргумент должен быть положительным числом — идентификатор пользователя в Telegram." };
  }
  const delta = Number(deltaRaw);
  if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
    return { error: "Второй аргумент — целое число драм (можно отрицательное), не ноль." };
  }
  if (Math.abs(delta) > MAX_ABS_DELTA) {
    return { error: `Слишком большое изменение за раз (максимум по модулю ${MAX_ABS_DELTA}).` };
  }
  return { targetId, delta };
}

function parseAddPointsArgs(
  text: string,
): { kind: "id"; targetId: number; delta: number } | { kind: "username"; username: string; delta: number } | { error: string } {
  const parts = text.trim().split(/\s+/).slice(1);
  if (parts.length < 2) {
    return {
      error:
        "Укажите @username или числовой id и количество очков.\n" +
        "Пример: /add_points @yevgeniap 500\n" +
        "Пример: /add_points 558831784 500",
    };
  }
  const whoRaw = parts[0]!.replace(/^@/, "").trim();
  const deltaRaw = parts[1]!;
  const delta = Number(deltaRaw);
  if (!Number.isFinite(delta) || !Number.isInteger(delta) || delta === 0) {
    return { error: "Второй аргумент — целое число очков (можно отрицательное), не ноль." };
  }
  if (Math.abs(delta) > MAX_ABS_DELTA) {
    return { error: `Слишком большое изменение за раз (максимум по модулю ${MAX_ABS_DELTA}).` };
  }
  if (/^\d+$/.test(whoRaw)) {
    const targetId = Number(whoRaw);
    if (!Number.isSafeInteger(targetId) || targetId <= 0) {
      return { error: "Некорректный числовой id." };
    }
    return { kind: "id", targetId, delta };
  }
  if (!whoRaw.length) {
    return { error: "Укажите @username или числовой id." };
  }
  return { kind: "username", username: whoRaw.toLowerCase(), delta };
}

async function resolveAddPointsTarget(
  prisma: PrismaClient,
  parsed: ReturnType<typeof parseAddPointsArgs>,
): Promise<{ targetId: number; delta: number } | { error: string }> {
  if ("error" in parsed) return parsed;
  if (parsed.kind === "id") return { targetId: parsed.targetId, delta: parsed.delta };
  const u = await prisma.user.findFirst({
    where: { username: { equals: parsed.username, mode: "insensitive" } },
    select: { tgId: true },
  });
  if (!u) {
    return {
      error:
        `Пользователь @${parsed.username} не найден в базе бота. ` +
        `Пусть он напишет в чате клуба или нажмёт /start в личке с ботом.`,
    };
  }
  return { targetId: Number(u.tgId), delta: parsed.delta };
}

export async function syncRankTitleInTrackedChats(
  telegram: Telegraf["telegram"],
  prisma: PrismaClient,
  env: EnvShape,
  targetTelegramUserId: number,
): Promise<string[]> {
  const lines: string[] = [];
  const refs = rankTitleSyncChatIdRefs(env);
  for (const idStr of refs) {
    try {
      const chat = await telegram.getChat(idStr);
      const chatId = Number(idStr);
      if (!Number.isFinite(chatId)) continue;
      const title = "title" in chat && chat.title ? String(chat.title) : idStr;
      const r = await syncUserRankCustomTitle(telegram, prisma, env, chatId, chat.type, targetTelegramUserId);
      if (r.ok) {
        lines.push(
          r.detail
            ? `«${title}»: ${r.detail}.`
            : `«${title}»: плашка звания выставлена.`,
        );
      } else {
        lines.push(`«${title}»: ошибка Telegram — ${r.error}`);
      }
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      lines.push(`Чат ${idStr}: ${err}`);
      console.error("dramAdjust: sync chat", idStr, e);
    }
  }
  return lines;
}

async function applyDramAdjustment(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  targetId: number,
  delta: number,
): Promise<string> {
  const u = await prisma.user.findUnique({
    where: { tgId: BigInt(targetId) },
  });
  if (!u) {
    return `Пользователь с номером ${targetId} в Telegram не найден в базе. Пусть он напишет в отслеживаемом чате или нажмёт /start в личном чате с ботом.`;
  }

  const oldXp = u.xp;
  const oldTier = rankTierFromDrams(oldXp);
  const newXp = Math.max(0, oldXp + delta);
  const newTier = rankTierFromDrams(newXp);
  const row = rankRowForDrams(newXp);

  await prisma.user.update({
    where: { id: u.id },
    data: {
      xp: newXp,
      level: newTier,
      pendingRankTitleSync: false,
    },
  });

  const syncLines = await syncRankTitleInTrackedChats(bot.telegram, prisma, env, targetId);

  return (
    `Готово.\n` +
    `Пользователь, номер в Telegram: ${targetId}\n` +
    `Драмы: ${oldXp} → ${newXp} (${delta > 0 ? "+" : ""}${delta})\n` +
    `Ранг: ${oldTier} → ${newTier}\n` +
    `Звание: ${row.title}\n\n` +
    `Синхронизация плашки в чатах:\n` +
    (syncLines.length ? syncLines.map((l) => `• ${l}`).join("\n") : "— в настройках не заданы тестовый или основной чат —") +
    `\n\nЕсли ошибка про права — у бота в группе должно быть право «управлять тегами участников» (can_manage_tags).`
  );
}

/**
 * Только личка, только создатель бота: ручная надбавка/убавка драм (для проверки званий).
 */
export function registerDramAdjustCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("adjust_drams", async (ctx) => {
    if (!(await requirePrivateCreator(ctx, env))) return;
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const parsed = parseAdjustArgs(text);
    if ("error" in parsed) {
      await ctx.reply(parsed.error);
      return;
    }
    const { targetId, delta } = parsed;
    await ctx.reply(await applyDramAdjustment(bot, prisma, env, targetId, delta));
  });

  bot.command("add_points", async (ctx) => {
    if (!(await requirePrivateCreator(ctx, env))) return;
    const text = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const raw = parseAddPointsArgs(text);
    const resolved = await resolveAddPointsTarget(prisma, raw);
    if ("error" in resolved) {
      await ctx.reply(resolved.error);
      return;
    }
    const { targetId, delta } = resolved;
    await ctx.reply(await applyDramAdjustment(bot, prisma, env, targetId, delta));
  });
}
