import type { Context } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { publicFamilyInlineKeyboard } from "../help/familyMenu.js";
import { GUEST_PRIVATE_ACCESS_DENIED } from "../modules/broadcaster/guestAccess.js";

/** Кто считается «создателем» для /cartel_set: явный BOT_CREATOR_* или модератор контента из .env. */
export function resolveBotCreatorTelegramUserId(env: EnvShape): number | null {
  return env.botCreatorTelegramUserId ?? env.contentModerationTelegramUserId ?? null;
}

export function parseCartelIdsFromJson(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  const out: number[] = [];
  for (const x of raw) {
    if (typeof x === "number" && Number.isInteger(x) && x > 0) {
      out.push(x);
      continue;
    }
    if (typeof x === "bigint") {
      const n = Number(x);
      if (n > 0 && Number.isInteger(n)) out.push(n);
      continue;
    }
    if (typeof x === "string" && /^\d+$/.test(x.trim())) {
      out.push(parseInt(x.trim(), 10));
    }
  }
  return [...new Set(out)];
}

/** Id из строки команды `/name 1,2 3` (пробел, запятая, точка с запятой). */
export function parseTelegramUserIdsFromCommandMessage(msgText: string, commandName: string): number[] {
  const rest = msgText.replace(new RegExp(`^/${commandName}(?:@\\S+)?\\s*`, "i"), "").trim();
  if (!rest) return [];
  const parts = rest.split(/[\s,;]+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const raw = p.replace(/^\+/, "").trim();
    if (!/^\d+$/.test(raw)) continue;
    const n = parseInt(raw, 10);
    if (n > 0) out.push(n);
  }
  return [...new Set(out)];
}

export async function loadCartelIds(prisma: PrismaClient): Promise<number[]> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { cartelAdminTgIdsJson: true },
  });
  return parseCartelIdsFromJson(row?.cartelAdminTgIdsJson);
}

/** Удалить id из списка Картеля в БД; возвращает новый список и фактически удалённые id. */
export function removeIdsFromCartelList(current: number[], remove: number[]): {
  next: number[];
  removed: number[];
} {
  const removeSet = new Set(remove);
  const removed = current.filter((id) => removeSet.has(id));
  const next = current.filter((id) => !removeSet.has(id));
  return { next, removed };
}

/** Создатель всегда входит в «Картель» по смыслу доступа к /help и настройкам приветствия. */
export async function isCartelMember(prisma: PrismaClient, env: EnvShape, uid: number): Promise<boolean> {
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator !== null && uid === creator) return true;
  if (env.cartelTelegramUserIdsFromEnv.includes(uid)) return true;
  const ids = await loadCartelIds(prisma);
  return ids.includes(uid);
}

export async function requirePrivateCartelMember(
  ctx: Context,
  prisma: PrismaClient,
  env: EnvShape,
  opts?: { silentIfNotPrivate?: boolean },
): Promise<boolean> {
  if (ctx.chat?.type !== "private") {
    if (!opts?.silentIfNotPrivate) {
      await ctx.reply(
        "Эта команда только в личном чате с ботом. Откройте бота в личку и отправьте команду там.",
      ).catch(() => {});
    }
    return false;
  }
  const uid = ctx.from?.id;
  if (uid == null) return false;
  if (await isCartelMember(prisma, env, uid)) return true;
  await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
  return false;
}

export async function requirePrivateCreator(ctx: Context, env: EnvShape): Promise<boolean> {
  if (ctx.chat?.type !== "private") {
    await ctx.reply("Команда только в личке с ботом.").catch(() => {});
    return false;
  }
  const uid = ctx.from?.id;
  if (uid == null) return false;
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator === null) {
    await ctx
      .reply(
        "Не задан создатель в настройках: укажите BOT_CREATOR_TELEGRAM_USER_ID или CONTENT_MODERATION_TELEGRAM_USER_ID в .env на сервере.",
      )
      .catch(() => {});
    return false;
  }
  if (uid !== creator) {
    await ctx.reply("Эту команду может отправить только создатель бота.").catch(() => {});
    return false;
  }
  return true;
}
