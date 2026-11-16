import type { Telegram } from "telegraf";
import type { EnvShape } from "../env.js";
import { rankTitleSyncChatIdRefs } from "../admin/dramAdjust.js";
import { isRankTitleTargetChat } from "../userSync.js";
import {
  canBotManageMemberTags,
  invalidateBotCanManageMemberTagsCache,
} from "./customTitleSync.js";

/**
 * Включает can_edit_tag в правах участников группы (self-edit своих тегов).
 * Admin-assigned tag от этого не зависит, но оставляем для UX.
 */
export async function ensureGroupMemberTagPermissions(
  telegram: Telegram,
  env: EnvShape,
): Promise<void> {
  for (const idStr of rankTitleSyncChatIdRefs(env)) {
    const chatId = Number(idStr);
    if (!Number.isFinite(chatId) || !isRankTitleTargetChat(chatId, env)) continue;
    try {
      const chat = await telegram.getChat(idStr);
      if (chat.type !== "supergroup" && chat.type !== "group") continue;
      await (telegram as unknown as { callApi: (m: string, p: object) => Promise<unknown> }).callApi(
        "setChatPermissions",
        {
          chat_id: chatId,
          use_independent_chat_permissions: true,
          permissions: {
            can_send_messages: true,
            can_send_audios: true,
            can_send_documents: true,
            can_send_photos: true,
            can_send_videos: true,
            can_send_video_notes: true,
            can_send_voice_notes: true,
            can_send_polls: true,
            can_send_other_messages: true,
            can_add_web_page_previews: true,
            can_change_info: false,
            can_invite_users: true,
            can_pin_messages: true,
            can_manage_topics: true,
            can_edit_tag: true,
          },
        },
      );
      console.log(`[member-tag-perms] can_edit_tag включён в чате ${idStr}`);
    } catch (e) {
      console.error("[member-tag-perms]", idStr, e);
    }
  }
}

/**
 * Проверяет can_manage_tags у бота. Self-promote в Telegram невозможен («can't promote self»),
 * поэтому только verify + явный warning. Без права sync уходит в admin custom title fallback.
 */
export async function ensureBotCanManageTags(
  telegram: Telegram,
  env: EnvShape,
  _botUserId: number,
): Promise<void> {
  for (const idStr of rankTitleSyncChatIdRefs(env)) {
    const chatId = Number(idStr);
    if (!Number.isFinite(chatId) || !isRankTitleTargetChat(chatId, env)) continue;
    try {
      invalidateBotCanManageMemberTagsCache(chatId);
      const ok = await canBotManageMemberTags(telegram, chatId);
      if (ok) {
        console.log(`[member-tag-perms] can_manage_tags=OK для бота в чате ${idStr}`);
      } else {
        console.warn(
          `[member-tag-perms] у бота НЕТ can_manage_tags в чате ${idStr}. ` +
            `Включите право «Manage tags» у бота вручную в Telegram. ` +
            `Без этого setChatMemberTag может падать; админ-плашки звания больше не выдаём.`,
        );
      }
    } catch (e) {
      console.error("[member-tag-perms] check bot tags:", idStr, e);
    }
  }
}
