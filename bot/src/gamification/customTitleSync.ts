import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";
import type { ChatMember } from "telegraf/types";
import type { EnvShape } from "../env.js";
import {
  loadCartelIds,
  resolveBotCreatorTelegramUserId,
} from "../admin/cartelAuth.js";
import { agentDebugLog } from "../debugSessionLog.js";
import { isRankTitleTargetChat } from "../userSync.js";
import { RANKS, rankRowForDrams, telegramRankBadgeFromTitle } from "./ranks.js";
import { setChatMemberRankTag } from "./memberTagApi.js";

/** Подпись у самого бота в группах званий (лимит Telegram 16 символов). */
export const BOT_ADMIN_BADGE_TITLE = "Картель";

const RANK_TITLE_SET = new Set(RANKS.map((r) => r.title));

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

/** Права Картеля при авто-восстановлении (не больше типичных прав бота). */
export const CARTEL_ADMIN_PROMOTE_RIGHTS = {
  is_anonymous: false,
  can_manage_chat: true,
  can_delete_messages: true,
  can_manage_video_chats: true,
  can_restrict_members: true,
  can_promote_members: true,
  can_change_info: true,
  can_invite_users: true,
  can_pin_messages: true,
  can_manage_topics: false,
  can_post_stories: false,
  can_edit_stories: false,
  can_delete_stories: false,
} as const;

/** Кэш: удалось ли setChatMemberTag в чате (обновляется по факту API). */
const botCanManageTagsByChat = new Map<number, boolean>();

/** Анти-шторм: один sync на (chat,user) одновременно. */
const syncInFlight = new Set<string>();

/**
 * «Тихая» админка, которую бот ставил ради плашки звания.
 * Критерий: подпись = одно из званий, без прав модерации (delete/restrict/promote).
 */
export function isSilentRankBadgeAdmin(member: ChatMember): boolean {
  if (member.status !== "administrator" || member.user.is_bot) return false;
  if (member.can_promote_members) return false;
  if (member.can_delete_messages) return false;
  if (member.can_restrict_members) return false;
  const title = member.custom_title?.trim() ?? "";
  if (!title || !RANK_TITLE_SET.has(title)) return false;
  return true;
}

/** Настоящий модератор — не снимать при очистке. */
export function isRealChatModeratorAdmin(member: ChatMember): boolean {
  if (member.status !== "administrator" || member.user.is_bot) return false;
  return !isSilentRankBadgeAdmin(member);
}

export function isMemberEligibleForRankTag(member: ChatMember): boolean {
  if (member.status === "member") return true;
  if (member.status === "restricted" && "is_member" in member && member.is_member === true) {
    return true;
  }
  return false;
}

export function readMemberTag(member: ChatMember): string {
  if ("tag" in member && typeof (member as { tag?: string }).tag === "string") {
    return (member as { tag: string }).tag;
  }
  return "";
}

export type SyncRankTitleResult =
  | { ok: true; detail?: string }
  | { ok: false; error: string };

/** Совместимость со selftest: admin-path для званий отключён. */
export function shouldUseForumAdminRankBadge(_chatType: string, _isForum: boolean): boolean {
  return false;
}

export function isMemberTagPermissionError(message: string): boolean {
  return /CHAT_ADMIN_REQUIRED|not enough rights|can_manage_tags|CHAT_MEMBER_TAG/i.test(message);
}

export function invalidateBotCanManageMemberTagsCache(chatId?: number): void {
  if (chatId == null) botCanManageTagsByChat.clear();
  else botCanManageTagsByChat.delete(chatId);
}

/** Проверка can_manage_tags у бота (self-promote невозможен). */
export async function canBotManageMemberTags(
  telegram: Telegram,
  chatId: number,
): Promise<boolean> {
  const cached = botCanManageTagsByChat.get(chatId);
  if (cached !== undefined) {
    // #region agent log
    agentDebugLog(
      "customTitleSync.ts:canBotManageMemberTags",
      "cache hit",
      { chatId, cached },
      "D",
      "post-fix",
    );
    // #endregion
    return cached;
  }

  const me = await telegram.getMe();
  const botMember = await telegram.getChatMember(chatId, me.id);
  let ok = false;
  let rawCanManageTags: boolean | null = null;
  if (botMember.status === "administrator") {
    const flags = botMember as { can_manage_tags?: boolean };
    rawCanManageTags =
      typeof flags.can_manage_tags === "boolean" ? flags.can_manage_tags : null;
    ok = flags.can_manage_tags === true;
  }
  botCanManageTagsByChat.set(chatId, ok);
  // #region agent log
  agentDebugLog(
    "customTitleSync.ts:canBotManageMemberTags",
    "live check",
    {
      chatId,
      botStatus: botMember.status,
      rawCanManageTags,
      ok,
    },
    "A",
    "post-fix",
  );
  // #endregion
  return ok;
}

function telegramErrorText(e: unknown): string {
  if (typeof e === "object" && e !== null) {
    const o = e as Record<string, unknown>;
    const resp = o.response as Record<string, unknown> | undefined;
    if (resp && typeof resp.description === "string") return resp.description;
    if (typeof o.description === "string") return o.description;
  }
  if (e instanceof Error) return e.message;
  return String(e);
}

export async function isProtectedRankUser(
  prisma: PrismaClient,
  env: EnvShape,
  telegramUserId: number,
): Promise<boolean> {
  const creator = resolveBotCreatorTelegramUserId(env);
  if (creator !== null && creator === telegramUserId) return true;
  if (env.cartelTelegramUserIdsFromEnv.includes(telegramUserId)) return true;
  return (await loadCartelIds(prisma)).includes(telegramUserId);
}

/**
 * Подпись «Картель» у бота-администратора (бот остаётся админом).
 */
export async function syncBotRankBadgeTitle(
  telegram: Telegram,
  env: EnvShape,
  botUserId: number,
  chatIdRefs: readonly string[],
): Promise<void> {
  if (env.disableCustomRankTitles) return;
  const badge = telegramRankBadgeFromTitle(BOT_ADMIN_BADGE_TITLE);
  for (const idStr of chatIdRefs) {
    try {
      const chat = await telegram.getChat(idStr);
      const chatId = Number(idStr);
      if (!Number.isFinite(chatId)) continue;
      if (chat.type !== "group" && chat.type !== "supergroup") continue;
      if (!isRankTitleTargetChat(chatId, env)) continue;
      await telegram.setChatAdministratorCustomTitle(chatId, botUserId, badge);
    } catch (e) {
      console.error("syncBotRankBadgeTitle:", idStr, e);
    }
  }
}

/**
 * Только серые member tags (setChatMemberTag). Админки ради звания больше не выдаём.
 * Тихих админов под звание снимаем и переводим на tag.
 */
export async function syncUserRankCustomTitle(
  telegram: Telegram,
  prisma: PrismaClient,
  env: EnvShape,
  chatId: number,
  chatType: string,
  telegramUserId: number,
): Promise<SyncRankTitleResult> {
  if (env.disableCustomRankTitles) {
    return { ok: true, detail: "DISABLE_CUSTOM_RANK_TITLES" };
  }
  if (!isRankTitleTargetChat(chatId, env)) {
    return { ok: true, detail: "чат не в списке званий (TEST/MAIN/RANK_TITLE_SYNC)" };
  }
  if (chatType !== "supergroup" && chatType !== "group") {
    return { ok: true, detail: `тип чата «${chatType}» — без плашки звания` };
  }

  const u = await prisma.user.findUnique({
    where: { tgId: BigInt(telegramUserId) },
  });
  if (!u) {
    return { ok: true, detail: "нет пользователя в БД" };
  }

  const { title } = rankRowForDrams(u.xp);
  const tag = telegramRankBadgeFromTitle(title);
  const protectedUser = await isProtectedRankUser(prisma, env, telegramUserId);
  const inflightKey = `${chatId}:${telegramUserId}`;
  if (syncInFlight.has(inflightKey)) {
    return { ok: true, detail: "sync already in flight" };
  }
  syncInFlight.add(inflightKey);

  try {
    let member = await telegram.getChatMember(chatId, telegramUserId);
    if (member.status === "creator") {
      return { ok: true, detail: "создатель чата — плашку меняет только владелец Telegram" };
    }

    if (member.status === "administrator") {
      if (protectedUser) {
        const cartelBadge = telegramRankBadgeFromTitle(BOT_ADMIN_BADGE_TITLE);
        const current = "custom_title" in member ? member.custom_title?.trim() ?? "" : "";
        const editable = "can_be_edited" in member ? member.can_be_edited !== false : true;
        const canPromote =
          "can_promote_members" in member ? Boolean(member.can_promote_members) : false;
        if (editable && !canPromote) {
          try {
            await telegram.promoteChatMember(chatId, telegramUserId, CARTEL_ADMIN_PROMOTE_RIGHTS);
            member = await telegram.getChatMember(chatId, telegramUserId);
          } catch (e) {
            console.error("syncUserRankCustomTitle protected promote:", chatId, telegramUserId, e);
          }
        }
        if (editable) {
          const titleNow =
            "custom_title" in member ? member.custom_title?.trim() ?? "" : current;
          if (titleNow !== cartelBadge) {
            try {
              await telegram.setChatAdministratorCustomTitle(chatId, telegramUserId, cartelBadge);
            } catch (e) {
              console.error("syncUserRankCustomTitle protected title:", chatId, telegramUserId, e);
            }
          }
        }
        return { ok: true, detail: "защищённый админ (картель/создатель) — админку не снимаем" };
      }

      if (isSilentRankBadgeAdmin(member)) {
        // #region agent log
        agentDebugLog(
          "customTitleSync.ts:sync:silentAdmin",
          "demote silent admin → member tag",
          {
            chatId,
            telegramUserId,
            currentTitle:
              "custom_title" in member ? member.custom_title?.trim() ?? "" : "",
          },
          "C",
          "post-fix",
        );
        // #endregion
        await telegram.promoteChatMember(chatId, telegramUserId, DEMOTE_ALL_FALSE);
        member = await telegram.getChatMember(chatId, telegramUserId);
      } else {
        return { ok: true, detail: "настоящий модератор — плашку не меняем" };
      }
    }

    if (protectedUser && isMemberEligibleForRankTag(member)) {
      return { ok: true, detail: "защищённый участник без админки — серый тег не ставим" };
    }

    if (!isMemberEligibleForRankTag(member)) {
      return { ok: true, detail: `статус в чате: ${member.status}` };
    }

    const currentTag = readMemberTag(member);
    // #region agent log
    agentDebugLog(
      "customTitleSync.ts:sync:eligibleMember",
      "member-tag only path",
      {
        chatId,
        telegramUserId,
        memberStatus: member.status,
        desiredTag: tag,
        currentMemberTag: currentTag,
      },
      "E",
      "post-fix",
    );
    // #endregion

    if (currentTag === tag) {
      botCanManageTagsByChat.set(chatId, true);
      return { ok: true, detail: "плашка уже актуальна" };
    }

    try {
      await setChatMemberRankTag(telegram, chatId, telegramUserId, tag);
      botCanManageTagsByChat.set(chatId, true);
      // #region agent log
      agentDebugLog(
        "customTitleSync.ts:sync:setChatMemberTag",
        "MEMBER TAG OK",
        { chatId, telegramUserId, tag },
        "B",
        "post-fix",
      );
      // #endregion
      return { ok: true, detail: "плашка звания выставлена" };
    } catch (e) {
      const msg = telegramErrorText(e);
      // #region agent log
      agentDebugLog(
        "customTitleSync.ts:sync:setChatMemberTag",
        "MEMBER TAG FAIL (no admin fallback)",
        { chatId, telegramUserId, tag, error: msg },
        "B",
        "post-fix",
      );
      // #endregion
      if (isMemberTagPermissionError(msg)) {
        botCanManageTagsByChat.set(chatId, false);
        console.error(
          `[rank-title-sync] setChatMemberTag недоступен (${msg}). ` +
            `Включите у бота право Manage tags вручную. Админ-плашки больше не выдаём.`,
          chatId,
          telegramUserId,
        );
        return { ok: false, error: msg };
      }
      throw e;
    }
  } catch (e) {
    const msg = telegramErrorText(e);
    console.error("syncUserRankCustomTitle:", chatId, telegramUserId, e);
    return { ok: false, error: msg };
  } finally {
    syncInFlight.delete(inflightKey);
  }
}
