import { Telegraf } from "telegraf";
import type { Update } from "telegraf/types";
import type { PrismaClient } from "@prisma/client";
import { isCartelMember } from "../admin/cartelAuth.js";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { GUEST_PRIVATE_ACCESS_DENIED } from "../modules/broadcaster/guestAccess.js";
import { triggerAnnounceFromGoogleSheet } from "../modules/preflightPoster/registerPreflightPoster.js";
import { publicFamilyInlineKeyboard } from "./familyMenu.js";
export { cartelQuickInlineKeyboard, publicFamilyInlineKeyboard } from "./familyMenu.js";

/** Кнопки tap_* (кроме семьи/приглашений) — только Картель. */
const CARTEL_TAP_COMMANDS = new Set([
  "top",
  "dbcheck",
  "aicheck",
  "draft_post",
  "announce_prompt",
  "start",
  "help",
  "bot_listen",
  "cartel_set",
  "cartel_add",
  "sync_admins",
  "say_hi_setup",
  "new_member_welcome_setup",
  "say_hi",
  "forum_gate",
]);

/**
 * Нажатие кнопки прогоняет тот же стек, что и текстовая команда `/…`.
 * Кнопки семьи/приглашений (join_family, invite_*) — в registerBroadcaster.
 */
export function registerCartelTapDispatcher(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.action(
    /^tap_(?!join_family|invite_stats|invite_family_base|invite_last_announce|invite_meeting|invite_announce_pay_choice|invite_send_free|invite_send_paid|invite_audience_all|invite_audience_creator|invite_use_last_announce)(.+)$/,
    async (ctx) => {
    const cmd = ctx.match?.[1];
    const from = ctx.from;
    const msg = ctx.callbackQuery?.message;
    const chat =
      ctx.chat ?? (msg && typeof msg === "object" && "chat" in msg ? msg.chat : undefined);

    if (!cmd || !from) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    if (!chat) {
      await ctx.answerCbQuery("Сообщение устарело — откройте /help ещё раз.").catch(() => {});
      return;
    }
    if (chat.type !== "private") {
      await ctx.answerCbQuery("Только в личке с ботом").catch(() => {});
      return;
    }

    if (CARTEL_TAP_COMMANDS.has(cmd)) {
      if (!(await isCartelMember(prisma, env, from.id))) {
        await ctx.answerCbQuery(GUEST_PRIVATE_ACCESS_DENIED).catch(() => {});
        await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
        return;
      }
    }

    if (cmd === "draft_post") {
      await ctx.answerCbQuery().catch(() => {});
      await triggerAnnounceFromGoogleSheet(bot, prisma, env, aiKeys, from.id, async (line, html) => {
        if (html) await ctx.telegram.sendMessage(chat.id, line, { parse_mode: "HTML" }).catch(() => {});
        else await ctx.telegram.sendMessage(chat.id, line).catch(() => {});
      });
      return;
    }

    await ctx.answerCbQuery().catch(() => {});

    const text = `/${cmd}`;
    const fromUser = {
      id: from.id,
      is_bot: from.is_bot ?? false,
      first_name: from.first_name,
      ...(from.last_name != null ? { last_name: from.last_name } : {}),
      ...(from.username != null ? { username: from.username } : {}),
      ...(from.language_code != null ? { language_code: from.language_code } : {}),
    };

    const upd: Update.MessageUpdate = {
      update_id: (Date.now() ^ Math.floor(Math.random() * 2 ** 30)) >>> 0,
      message: {
        message_id: (Math.floor(Math.random() * 2 ** 30) || 1) >>> 0,
        date: Math.floor(Date.now() / 1000),
        chat,
        from: fromUser,
        text,
        entities: [{ offset: 0, length: text.length, type: "bot_command" }],
      },
    };

    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await bot.handleUpdate(upd);
    } catch (e) {
      console.error("cartelQuickMenu handleUpdate:", e);
      await ctx.telegram
        .sendMessage(
          chat.id,
          "Не удалось выполнить команду с кнопки. Введите ту же команду текстом в чате.",
        )
        .catch(() => {});
    }
  });
}
