import type { Context, Telegraf } from "telegraf";
import type { ChatMember, User } from "telegraf/types";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { syncUserRankCustomTitle } from "../gamification/customTitleSync.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import { loadNewMemberWelcomePhrases } from "../welcome/newMemberWelcomeMessages.js";
import { WelcomeStateStore } from "./welcomeState.js";

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Telegram supplies validated usernames/IDs; names remain untrusted display text. */
export function formatMentionHtml(user: User): string {
  const username = user.username?.trim();
  if (username) return `@${escapeHtml(username)}`;
  const name = [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || "друг";
  return `<a href="tg://user?id=${user.id}">${escapeHtml(name)}</a>`;
}

export function formatMentionPlain(user: User): string {
  const username = user.username?.trim();
  return username ? `@${username}` : [user.first_name, user.last_name].filter(Boolean).join(" ").trim() || "друг";
}

function stripHtmlToPlain(html: string): string {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
}

export function isActiveMembership(member: ChatMember): boolean {
  return member.status === "member" || member.status === "administrator" || member.status === "creator" ||
    (member.status === "restricted" && member.is_member === true);
}

/** Retry plain text only when Telegram explicitly rejected HTML before sending. */
function isDefiniteHtmlRejection(error: unknown): boolean {
  const response = (error as { response?: { error_code?: number; description?: string } } | null)?.response;
  return response?.error_code === 400 && /can't parse entities|unsupported start tag|can't find end/i.test(response.description ?? "");
}

export type NewMemberWelcomeOptions = {
  stateFile?: string;
  phraseLoader?: () => string[];
  randomIndex?: (maximum: number) => number;
  syncRank?: typeof syncUserRankCustomTitle;
};

/**
 * Welcomes genuine arrivals to the configured club group. Both Telegram join
 * transports share durable claims and one shuffled phrase bag. Existing custom
 * HTML overrides retain priority over the bundled phrases.
 */
export function registerNewMemberWelcome(bot: Telegraf, prisma: PrismaClient, env: EnvShape, options: NewMemberWelcomeOptions = {}): void {
  const store = new WelcomeStateStore(options.stateFile, options.randomIndex);
  const loadPhrases = options.phraseLoader ?? loadNewMemberWelcomePhrases;
  const syncRank = options.syncRank ?? syncUserRankCustomTitle;

  const welcome = async (ctx: Context, users: User[], joinedAt: number, syncRankOnMessage: boolean) => {
    const chat = ctx.chat;
    if (!chat || !["group", "supergroup"].includes(chat.type) || !Number.isSafeInteger(joinedAt) || joinedAt <= 0) return;
    // A production club ID takes precedence over the development/test chat.
    const clubId = env.mainChatId?.trim() || env.testChatId;
    if (String(chat.id) !== clubId || !(await isTrackedChatAsync(chat.id, env, prisma))) return;
    const row = await prisma.contentConfig.findUnique({ where: { id: 1 }, select: { newMemberWelcomeMessageOverride: true } });
    const override = row?.newMemberWelcomeMessageOverride?.trim() || null;
    const phrases = override ? null : loadPhrases();
    const fallback = "Барев! 👋 Рады знакомству. Располагайся, читай и подключайся к разговору, когда захочется.";
    for (const user of users) {
      if (user.is_bot || user.id === ctx.botInfo?.id || !Number.isSafeInteger(user.id) || user.id <= 0) continue;
      try {
        const claim = await store.claim(chat.id, user.id, joinedAt, phrases?.length ? phrases : null);
        if (!claim) continue;
        const mentionHtml = formatMentionHtml(user), mentionPlain = formatMentionPlain(user);
        const body = claim.phrase ?? fallback;
        const html = override ? override.replace(/\{mention\}/gi, mentionHtml) : `${mentionHtml}\n\n${escapeHtml(body)}`;
        // Strip trusted template markup before inserting the untrusted plain name.
        const plain = override ? stripHtmlToPlain(override).replace(/\{mention\}/gi, mentionPlain) : `${mentionPlain}\n\n${body}`;
        let sent = false;
        try {
          await ctx.reply(html, { parse_mode: "HTML" });
          sent = true;
        } catch (error) {
          if (isDefiniteHtmlRejection(error)) {
            try { await ctx.reply(plain); sent = true; } catch { /* The saved claim prevents duplicate retries. */ }
          }
          if (!sent) console.error("[onboarding] Welcome delivery failed; automatic duplicate suppressed");
        }
        await store.finish(chat.id, user.id, joinedAt, sent);
        // chat_member updates already reach the existing rank-sync handler later.
        if (sent && syncRankOnMessage) {
          try { await syncRank(bot.telegram, prisma, env, chat.id, chat.type, user.id); }
          catch { console.error("[onboarding] Rank synchronization after welcome failed"); }
        }
      } catch {
        // Corrupt/unwritable state fails closed instead of forgetting claims and
        // producing repeated public messages. Never print token-bearing errors.
        console.error("[onboarding] Welcome state unavailable; greeting skipped");
      }
    }
  };

  bot.on("message", async (ctx, next) => {
    const message = ctx.message;
    if (message && "new_chat_members" in message && Array.isArray(message.new_chat_members)) {
      await welcome(ctx, message.new_chat_members, message.date, true);
    }
    return next();
  });
  bot.on("chat_member", async (ctx, next) => {
    const update = ctx.chatMember;
    if (update && !isActiveMembership(update.old_chat_member) && isActiveMembership(update.new_chat_member)) {
      await welcome(ctx, [update.new_chat_member.user], update.date, false);
    }
    return next();
  });
}
