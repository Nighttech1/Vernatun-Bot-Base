import type { PrismaClient } from "@prisma/client";
import { computeStreakAdvance, utcDayOnly } from "./streak.js";
import { rankTierFromDrams } from "./ranks.js";

/** Кулдаун квиза (и отдельно от сообщений ч.12). */
export const XP_GRANT_COOLDOWN_MS = 120_000;

/** Часть 12: не чаще 1 раза в минуту — драмы за обычное сообщение. */
export const MESSAGE_XP_COOLDOWN_MS = 60_000;

/** Максимум XP за календарные сутки (UTC) с любых механик. */
export const XP_DAILY_CAP = 200;

/** XP за верный ответ в викторине (ч.9 плана). */
export const QUIZ_CORRECT_XP = 15;

/** Драмы за засчитанное сообщение (ч.12: фикс 5, без множителя серии). */
export const MESSAGE_XP_BASE = 5;

/** Драмы за ответ на чужое сообщение (ч.11). */
export const REPLY_XP_BONUS = 10;

export type XpGrantPayload =
  | { kind: "quiz"; amount: number }
  | { kind: "message"; baseAmount: number }
  | { kind: "reply"; amount: number };

export type GrantXpResult =
  | { ok: true; added: number; totalXp: number; level: number; rankIncreased: boolean }
  | { ok: false; reason: "no_user" | "cooldown" | "daily_cap" };

/**
 * Начисляет драмы (xp) с кулдаунами, дневным потолком, серией дней и рангом 1..30 (ч.12).
 */
export async function tryGrantXp(
  prisma: PrismaClient,
  telegramUserId: number,
  payload: XpGrantPayload,
): Promise<GrantXpResult> {
  const user = await prisma.user.findUnique({
    where: { tgId: BigInt(telegramUserId) },
  });
  if (!user) {
    return { ok: false, reason: "no_user" };
  }

  const oldRank = rankTierFromDrams(user.xp);
  const now = new Date();

  if (payload.kind === "reply") {
    if (user.lastReplyXpGrantedAt != null) {
      const delta = now.getTime() - user.lastReplyXpGrantedAt.getTime();
      if (delta < XP_GRANT_COOLDOWN_MS) {
        return { ok: false, reason: "cooldown" };
      }
    }
  } else if (payload.kind === "message") {
    if (user.lastMessageXpGrantedAt != null) {
      const delta = now.getTime() - user.lastMessageXpGrantedAt.getTime();
      if (delta < MESSAGE_XP_COOLDOWN_MS) {
        return { ok: false, reason: "cooldown" };
      }
    }
  } else {
    if (user.lastXpGrantedAt != null) {
      const delta = now.getTime() - user.lastXpGrantedAt.getTime();
      if (delta < XP_GRANT_COOLDOWN_MS) {
        return { ok: false, reason: "cooldown" };
      }
    }
  }

  const streakState = computeStreakAdvance(user.lastStreakUtcDate, user.streak, now);

  let finalAmount: number;
  if (payload.kind === "quiz") {
    finalAmount = payload.amount;
  } else if (payload.kind === "reply") {
    finalAmount = Math.max(1, Math.round(payload.amount));
  } else {
    finalAmount = Math.max(1, Math.round(payload.baseAmount));
  }

  const todayUtc = utcDayOnly(now);
  let grantedToday = user.xpGrantedToday;
  if (user.xpDayDate == null || utcDayOnly(user.xpDayDate).getTime() !== todayUtc.getTime()) {
    grantedToday = 0;
  }

  if (grantedToday + finalAmount > XP_DAILY_CAP) {
    return { ok: false, reason: "daily_cap" };
  }

  const totalXp = user.xp + finalAmount;
  const level = rankTierFromDrams(totalXp);
  const rankIncreased = level > oldRank;

  const baseData = {
    xp: totalXp,
    level,
    xpDayDate: todayUtc,
    xpGrantedToday: grantedToday + finalAmount,
    lastActiveDate: now,
    streak: streakState.streak,
    lastStreakUtcDate: streakState.lastStreakUtcDate,
  };

  const xpPatch =
    payload.kind === "reply"
      ? { ...baseData, lastReplyXpGrantedAt: now }
      : payload.kind === "message"
        ? { ...baseData, lastMessageXpGrantedAt: now }
        : { ...baseData, lastXpGrantedAt: now };

  await prisma.user.update({
    where: { id: user.id },
    data: xpPatch,
  });

  return { ok: true, added: finalAmount, totalXp, level, rankIncreased };
}
