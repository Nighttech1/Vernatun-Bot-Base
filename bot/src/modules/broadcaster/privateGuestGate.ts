import { referral } from "../growth/feed.js";
import { miniAppUrl } from "../calendar/url.js";
import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import { isCartelMember } from "../../admin/cartelAuth.js";
import { extractCommandName } from "../../admin/privateAuth.js";
import type { EnvShape } from "../../env.js";
import { publicFamilyInlineKeyboard } from "../../help/familyMenu.js";
import { CB_JOIN_FAMILY } from "../../help/familyMenu.js";
import {
  evaluatePrivateGuestGate,
  GUEST_PRIVATE_ACCESS_DENIED,
} from "./guestAccess.js";
import { hasGuestPrivateIntro, markGuestPrivateIntro } from "./guestPrivateIntro.js";

/** Минимальный текст — Telegram требует непустое сообщение; кнопка «Вступить в семью» главное. */
const FIRST_CONTACT_REPLY_TEXT = "👇";

async function replyGuestDenied(ctx: Context): Promise<void> {
  await ctx.reply(GUEST_PRIVATE_ACCESS_DENIED, publicFamilyInlineKeyboard()).catch(() => {});
}

async function replyFirstContactOnlyButton(ctx: Context): Promise<void> {
  await ctx.reply(FIRST_CONTACT_REPLY_TEXT, publicFamilyInlineKeyboard()).catch(() => {});
}

/**
 * В личке для не-Картеля: только /start (после первого контакта), кнопка «Вступить в семью» и опросы.
 * Первое сообщение — только кнопка, без текста про Картель.
 */
export function registerPrivateGuestGate(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    const from = ctx.from;
    const uid = from?.id;
    const cb = ctx.callbackQuery;
    const callbackData = cb && "data" in cb ? cb.data : undefined;

    if (chat?.type !== "private" || uid == null || from?.is_bot) {
      return next();
    }

    const sourceCard = ctx.message && "text" in ctx.message ? referral(ctx.message.text) : undefined;
    if (sourceCard && from) {
      await prisma.user.upsert({
        where: { tgId: BigInt(uid) },
        create: { tgId: BigInt(uid), growthContentId: sourceCard, username: from.username, displayName: from.first_name },
        update: { growthContentId: sourceCard },
      });
    }

    if (miniAppUrl() && ctx.message && "text" in ctx.message && /^\/start(?:@vernatunbot)?\s+schedule$/i.test(ctx.message.text.trim())) {
      await ctx.reply("Откройте расписание и выберите встречу.", publicFamilyInlineKeyboard());
      return;
    }
    if (await isCartelMember(prisma, env, uid)) return next();

    if ("poll_answer" in ctx.update && ctx.update.poll_answer) return next();
    if (callbackData === CB_JOIN_FAMILY || /^invite_paid:[a-z0-9]{1,24}$/.test(callbackData ?? "")) return next();

    const messageText =
      ctx.message && "text" in ctx.message && typeof ctx.message.text === "string"
        ? ctx.message.text
        : undefined;
    const cmd = messageText ? extractCommandName(messageText) : null;

    const decision = evaluatePrivateGuestGate({
      chatType: chat.type,
      isBot: from?.is_bot,
      isCartel: false,
      hasPollAnswer: false,
      callbackData,
      hasMessage: Boolean(ctx.message),
      messageText,
    });

    if (decision === "pass") {
      if (cmd === "start" && !(await hasGuestPrivateIntro(uid))) {
        await markGuestPrivateIntro(uid);
        await replyFirstContactOnlyButton(ctx);
        return;
      }
      return next();
    }

    const firstContact = !(await hasGuestPrivateIntro(uid));
    if (firstContact) {
      await markGuestPrivateIntro(uid);
      if (callbackData) {
        await ctx.answerCbQuery().catch(() => {});
      }
      await replyFirstContactOnlyButton(ctx);
      return;
    }

    if (callbackData) {
      await ctx.answerCbQuery(GUEST_PRIVATE_ACCESS_DENIED).catch(() => {});
    }
    await replyGuestDenied(ctx);
  });
}
