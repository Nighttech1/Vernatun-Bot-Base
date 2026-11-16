import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";

/** Поля Telegram User, достаточные для upsert в БД. */
export type TelegramUserLike = {
  id: number;
  is_bot?: boolean;
  username?: string | undefined;
  first_name: string;
  last_name?: string | undefined;
};

export type TrackedEnv = {
  testChatId: string;
  mainChatId: string;
};

export function isTrackedChat(chatId: number | undefined, e: TrackedEnv): boolean {
  if (chatId == null) return false;
  const s = String(chatId);
  return s === e.testChatId || (e.mainChatId !== "" && s === e.mainChatId);
}

export type RankTitleTargetEnv = TrackedEnv & {
  rankTitleSyncExtraChatIds: readonly string[];
};

/** Чаты, где разрешено менять подпись звания: TEST, MAIN и доп. из RANK_TITLE_SYNC_CHAT_IDS. */
export function isRankTitleTargetChat(chatId: number | undefined, e: RankTitleTargetEnv): boolean {
  if (isTrackedChat(chatId, e)) return true;
  if (chatId == null) return false;
  return e.rankTitleSyncExtraChatIds.includes(String(chatId));
}

export async function upsertUserFromTelegram(prisma: PrismaClient, user: TelegramUserLike): Promise<void> {
  if (user.is_bot) return;
  await prisma.user.upsert({
    where: { tgId: BigInt(user.id) },
    create: {
      tgId: BigInt(user.id),
      username: user.username ?? null,
      displayName: [user.first_name, user.last_name].filter(Boolean).join(" ") || null,
    },
    update: {
      username: user.username ?? null,
      displayName: [user.first_name, user.last_name].filter(Boolean).join(" ") || null,
    },
  });
}

/** Записывает в БД всех текущих администраторов чата (Bot API не даёт полный список участников). */
export async function upsertAdministratorsFromChat(
  prisma: PrismaClient,
  telegram: Telegram,
  chatId: number | string,
): Promise<number> {
  const admins = await telegram.getChatAdministrators(chatId);
  let n = 0;
  for (const member of admins) {
    const u = member.user;
    if (u.is_bot) continue;
    await upsertUserFromTelegram(prisma, u);
    n++;
  }
  return n;
}

export async function isChatAdmin(telegram: Telegram, chatId: number, userId: number): Promise<boolean> {
  const m = await telegram.getChatMember(chatId, userId);
  return m.status === "creator" || m.status === "administrator";
}
