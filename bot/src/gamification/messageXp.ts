import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { syncUserRankCustomTitle } from "./customTitleSync.js";
import { MESSAGE_XP_BASE, tryGrantXp } from "./xpGrant.js";

/** Минимум разных символов в тексте (после trim), чтобы начислить драмы за сообщение. */
export const MESSAGE_XP_MIN_UNIQUE_CHARS = 7;

/**
 * Упрощённое правило: если в сообщении не меньше N **различных** символов — начисляем драмы
 * (содержание не разбираем). Пустая строка после trim не считается.
 */
export function qualifiesForMessageXp(raw: string): boolean {
  const t = raw.trim();
  if (t.length === 0) return false;
  return new Set(Array.from(t)).size >= MESSAGE_XP_MIN_UNIQUE_CHARS;
}

/**
 * После userSync: в отслеживаемых группах — попытка начислить драмы за текст (кулдаун и потолок в tryGrantXp).
 */
export function registerMessageXpMiddleware(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    if (!msg || !("text" in msg)) return next();

    const chat = ctx.chat;
    if (!chat || chat.type === "private") return next();
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();

    const from = ctx.from;
    if (!from || from.is_bot) return next();

    if (!qualifiesForMessageXp(msg.text)) return next();

    try {
      const r = await tryGrantXp(prisma, from.id, { kind: "message", baseAmount: MESSAGE_XP_BASE });
      if (r.ok && chat) {
        const sync = await syncUserRankCustomTitle(bot.telegram, prisma, env, chat.id, chat.type, from.id);
        if (!sync.ok) console.error("messageXp: rank badge:", sync.error);
        else if (r.rankIncreased) {
          console.log(`[messageXp] ранг вырос → плашка: user ${from.id} (${sync.detail ?? "ok"})`);
        }
      }
    } catch (e) {
      console.error("messageXp middleware:", e);
    }

    return next();
  });
}
