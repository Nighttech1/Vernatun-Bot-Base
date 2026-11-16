import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { Message } from "telegraf/types";
import type { EnvShape } from "../env.js";
import { upsertUserFromTelegram, type TelegramUserLike } from "../userSync.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { utcDayOnly } from "./streak.js";
import { syncUserRankCustomTitle } from "./customTitleSync.js";
import { REPLY_XP_BONUS, tryGrantXp } from "./xpGrant.js";

export const THANKS_KARMA_BONUS = 20;

/** Сколько раз за календарные сутки UTC один пользователь может усилить джан другого за «спасибо». */
export const THANKS_KARMA_MAX_PER_PAIR_PER_UTC_DAY = 5;

/** Включена и частая опечатка без ղ — на случай старых привычек набора. */
const THANKS_MARKERS = [
  "спасибо",
  "мерси",
  "merci",
  "шноракалютюн",
  "շնորհակալություն",
  "շնորակալություն",
] as const;

export function messageHasThanksPhrase(text: string): boolean {
  const t = text.trim().normalize("NFC").toLowerCase();
  return THANKS_MARKERS.some((m) => t.includes(m));
}

function textFromMessage(msg: Message): string | undefined {
  if ("text" in msg && msg.text) return msg.text;
  if ("caption" in msg && msg.caption) return msg.caption;
  return undefined;
}

function asTelegramUserLike(u: { id: number; is_bot?: boolean; username?: string; first_name: string; last_name?: string }): TelegramUserLike {
  return {
    id: u.id,
    is_bot: u.is_bot,
    username: u.username,
    first_name: u.first_name,
    last_name: u.last_name,
  };
}

export async function tryGrantThanksKarma(
  prisma: PrismaClient,
  from: TelegramUserLike,
  to: TelegramUserLike,
): Promise<
  { ok: true; newKarma: number } | { ok: false; reason: "self" | "daily_pair_cap" | "missing_user" }
> {
  if (from.id === to.id) {
    return { ok: false, reason: "self" };
  }
  await upsertUserFromTelegram(prisma, from);
  await upsertUserFromTelegram(prisma, to);

  const fromRow = await prisma.user.findUnique({ where: { tgId: BigInt(from.id) } });
  const toRow = await prisma.user.findUnique({ where: { tgId: BigInt(to.id) } });
  if (!fromRow || !toRow) {
    return { ok: false, reason: "missing_user" };
  }

  const now = new Date();
  const dayStart = utcDayOnly(now);

  const n = await prisma.karmaEvent.count({
    where: {
      fromUserId: fromRow.id,
      toUserId: toRow.id,
      createdAt: { gte: dayStart },
    },
  });
  if (n >= THANKS_KARMA_MAX_PER_PAIR_PER_UTC_DAY) {
    return { ok: false, reason: "daily_pair_cap" };
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.karmaEvent.create({
      data: { fromUserId: fromRow.id, toUserId: toRow.id },
    });
    return tx.user.update({
      where: { id: toRow.id },
      data: { karma: { increment: THANKS_KARMA_BONUS } },
      select: { karma: true },
    });
  });

  return { ok: true, newKarma: updated.karma };
}

/**
 * Часть 11: ответ не себе и не боту — +10 драм отвечающему; если в тексте благодарность — +20 джан адресату (автору исходного сообщения). Сообщений в чат не шлём (без флуда).
 */
export function registerReplyThanksMiddleware(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  const telegram = bot.telegram;
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    if (!msg) return next();

    const chat = ctx.chat;
    if (!chat || chat.type === "private") return next();
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();

    const from = ctx.from;
    if (!from || from.is_bot) return next();

    if (!("reply_to_message" in msg) || !msg.reply_to_message) return next();
    const parent = msg.reply_to_message;
    if (!parent.from || parent.from.is_bot) return next();

    const target = parent.from;
    if (target.id === from.id) return next();

    try {
      const replyXp = await tryGrantXp(prisma, from.id, { kind: "reply", amount: REPLY_XP_BONUS });

      if (!replyXp.ok && replyXp.reason !== "cooldown" && replyXp.reason !== "daily_cap") {
        console.warn("replyThanks: reply xp not granted:", replyXp.reason);
      }
      if (replyXp.ok) {
        const sync = await syncUserRankCustomTitle(telegram, prisma, env, chat.id, chat.type, from.id);
        if (!sync.ok) console.error("replyThanks: custom title:", sync.error);
      }

      const raw = textFromMessage(msg);
      if (raw && messageHasThanksPhrase(raw)) {
        await tryGrantThanksKarma(prisma, asTelegramUserLike(from), asTelegramUserLike(target));
      }
    } catch (e) {
      console.error("replyThanks middleware:", e);
    }

    return next();
  });
}
