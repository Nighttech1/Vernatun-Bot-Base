import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";
import type { EnvShape } from "../env.js";
import {
  loadCartelIds,
  resolveBotCreatorTelegramUserId,
} from "../admin/cartelAuth.js";
import { rankTitleSyncChatIdRefs } from "../admin/dramAdjust.js";
import {
  isSilentRankBadgeAdmin,
  syncUserRankCustomTitle,
} from "./customTitleSync.js";

const DELAY_MS = 1100;
const MAX_DEMOTE_ROUNDS = 5;

const DEMOTE_ALL_FALSE = {
  is_anonymous: false,
  can_manage_chat: false,
  can_post_messages: false,
  can_edit_messages: false,
  can_delete_messages: false,
  can_manage_video_chats: false,
  can_restrict_members: false,
  can_promote_members: false,
  can_change_info: false,
  can_invite_users: false,
  can_pin_messages: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
  can_manage_topics: false,
} as const;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function telegramErrorText(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const o = e as Record<string, unknown>;
    const resp = o.response as Record<string, unknown> | undefined;
    if (resp && typeof resp.description === "string") return resp.description;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

function retryAfterMs(e: unknown): number | null {
  const m = /retry after (\d+)/i.exec(telegramErrorText(e));
  if (!m) return null;
  const sec = Number(m[1]);
  return Number.isFinite(sec) ? (sec + 1) * 1000 : null;
}

async function callTelegramWithRetry<T>(label: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const wait = retryAfterMs(e);
      if (wait != null && attempt < 6) {
        console.warn(`[rank-badge-cleanup] ${label}: flood wait ${wait}ms (попытка ${attempt})`);
        await delay(wait);
        continue;
      }
      throw e;
    }
  }
  throw new Error(`${label}: retries exhausted`);
}

export type RankBadgeStartupCleanupResult = {
  skipped: boolean;
  chats: number;
  demoted: number;
  tagsSet: number;
  tagErrors: number;
  protectedSkips: number;
  silentAdminsLeft: number;
  cleanupMarkedDone: boolean;
};

async function buildProtectedUserIds(
  prisma: PrismaClient,
  env: EnvShape,
  botUserId: number,
): Promise<Set<number>> {
  const protectedIds = new Set<number>([botUserId]);
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator !== null) protectedIds.add(creator);
  for (const id of env.cartelTelegramUserIdsFromEnv) protectedIds.add(id);
  for (const id of await loadCartelIds(prisma)) protectedIds.add(id);
  return protectedIds;
}

async function countSilentRankAdmins(
  telegram: Telegram,
  chatId: number,
  protectedIds: Set<number>,
): Promise<number> {
  const admins = await telegram.getChatAdministrators(chatId);
  let n = 0;
  for (const a of admins) {
    if (a.status === "creator" || protectedIds.has(a.user.id)) continue;
    if (isSilentRankBadgeAdmin(a)) n++;
  }
  return n;
}

async function demoteSilentRankAdminsInChat(
  telegram: Telegram,
  chatId: number,
  protectedIds: Set<number>,
): Promise<number> {
  let demoted = 0;
  for (let round = 0; round < MAX_DEMOTE_ROUNDS; round++) {
    const admins = await callTelegramWithRetry("getChatAdministrators", () =>
      telegram.getChatAdministrators(chatId),
    );
    let demotedThisRound = 0;
    for (const a of admins) {
      if (a.status === "creator" || protectedIds.has(a.user.id)) continue;
      if (!isSilentRankBadgeAdmin(a)) continue;
      try {
        await callTelegramWithRetry(`demote ${a.user.id}`, () =>
          telegram.promoteChatMember(chatId, a.user.id, DEMOTE_ALL_FALSE),
        );
        demoted++;
        demotedThisRound++;
        console.log(`[rank-badge-cleanup] снята тихая админка: chat=${chatId} user=${a.user.id}`);
      } catch (e) {
        console.error("[rank-badge-cleanup] demote:", chatId, a.user.id, e);
      }
      await delay(DELAY_MS);
    }
    if (demotedThisRound === 0) break;
  }
  return demoted;
}

/**
 * Одноразовая очистка «тихих» админок под звания и перевод на setChatMemberTag.
 * Повторяется при следующих стартах, пока не сняты все тихие админки (кроме защищённых).
 */
export async function runRankBadgeStartupCleanupIfNeeded(
  telegram: Telegram,
  prisma: PrismaClient,
  env: EnvShape,
  botUserId: number,
): Promise<RankBadgeStartupCleanupResult> {
  const cfg = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { rankBadgeAdminCleanupDone: true },
  });
  if (cfg?.rankBadgeAdminCleanupDone) {
    return {
      skipped: true,
      chats: 0,
      demoted: 0,
      tagsSet: 0,
      tagErrors: 0,
      protectedSkips: 0,
      silentAdminsLeft: 0,
      cleanupMarkedDone: true,
    };
  }

  if (env.disableCustomRankTitles) {
    console.log("[rank-badge-cleanup] пропуск: DISABLE_CUSTOM_RANK_TITLES");
    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: { id: 1, rankBadgeAdminCleanupDone: true },
      update: { rankBadgeAdminCleanupDone: true },
    });
    return {
      skipped: true,
      chats: 0,
      demoted: 0,
      tagsSet: 0,
      tagErrors: 0,
      protectedSkips: 0,
      silentAdminsLeft: 0,
      cleanupMarkedDone: true,
    };
  }

  const refsEarly = rankTitleSyncChatIdRefs(env);
  // Больше не пропускаем cleanup при отсутствии can_manage_tags:
  // сначала снимаем тихие админки, затем пробуем setChatMemberTag.

  const protectedIds = await buildProtectedUserIds(prisma, env, botUserId);
  const refs = refsEarly;
  let demoted = 0;
  let tagsSet = 0;
  let tagErrors = 0;
  let silentAdminsLeft = 0;

  console.log(
    `[rank-badge-cleanup] старт: чатов ${refs.length}, защищённых id (бот/картель/создатель): ${protectedIds.size}`,
  );

  for (const idStr of refs) {
    let chatId: number;
    let chatType: string;
    try {
      const chat = await telegram.getChat(idStr);
      chatId = Number(idStr);
      if (!Number.isFinite(chatId)) continue;
      chatType = chat.type;
      if (chatType !== "group" && chatType !== "supergroup") continue;
    } catch (e) {
      console.error("[rank-badge-cleanup] getChat:", idStr, e);
      continue;
    }

    demoted += await demoteSilentRankAdminsInChat(telegram, chatId, protectedIds);
    silentAdminsLeft += await countSilentRankAdmins(telegram, chatId, protectedIds);

    const users = await prisma.user.findMany({
      where: { xp: { gte: 0 } },
      select: { tgId: true },
    });
    for (const row of users) {
      const uid = Number(row.tgId);
      if (!Number.isFinite(uid) || uid <= 0) continue;

      const sync = await syncUserRankCustomTitle(telegram, prisma, env, chatId, chatType, uid);
      if (sync.ok) {
        if (sync.detail === "плашка звания выставлена") tagsSet++;
      } else if (!/member not found|PARTICIPANT_ID_INVALID/i.test(sync.error)) {
        tagErrors++;
      }
      await delay(DELAY_MS);
    }
  }

  const cleanupMarkedDone = silentAdminsLeft === 0;
  if (cleanupMarkedDone) {
    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: { id: 1, rankBadgeAdminCleanupDone: true },
      update: { rankBadgeAdminCleanupDone: true },
    });
  } else {
    console.warn(
      `[rank-badge-cleanup] осталось тихих админок: ${silentAdminsLeft} — повторим при следующем перезапуске бота`,
    );
  }

  console.log(
    `[rank-badge-cleanup] готово: снято админок ${demoted}, плашек ${tagsSet}, ошибок тегов ${tagErrors}, тихих админов осталось ${silentAdminsLeft}`,
  );

  return {
    skipped: false,
    chats: refs.length,
    demoted,
    tagsSet,
    tagErrors,
    protectedSkips: protectedIds.size,
    silentAdminsLeft,
    cleanupMarkedDone,
  };
}