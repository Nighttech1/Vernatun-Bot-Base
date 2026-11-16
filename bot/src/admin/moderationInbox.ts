import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import type { AiEnvKeys } from "../llm/keys.js";
import { reviseClubPost } from "../content/generateClubPost.js";
import {
  loadModerationDraft,
  publishModerationDraft,
  discardModerationDraft,
  saveModerationDraft,
  sendDraftToModeratorTelegram,
} from "../content/moderationPublish.js";
import { isClubGroupAdmin } from "./privateAuth.js";
import { requirePrivateCartelMember } from "./cartelAuth.js";

const REVISE_WAIT_MS = 12 * 60 * 1000;

/** Ожидание текста замечаний после /post_revise_begin. */
export const awaitingPostReviseInput = new Map<number, NodeJS.Timeout>();

function isAttackPhrase(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[!?.…]+$/u, "")
    .trim();
  return t === "в атаку";
}

export function registerModerationInbox(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  aiKeys: AiEnvKeys,
): void {
  bot.command("post_revise_begin", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    if (env.contentModerationTelegramUserId == null) {
      await ctx.reply(
        "Модерация через личный чат выключена: в настройках на сервере не указан номер модератора для черновиков.",
      );
      return;
    }
    const draft = await loadModerationDraft(prisma);
    if (!draft || draft.bodyText.trim().length < 5) {
      await ctx.reply("Нет активного черновика. Сначала /content_demo или дождитесь RSS.");
      return;
    }
    const uid = ctx.from!.id;
    if (awaitingPostReviseInput.has(uid)) clearTimeout(awaitingPostReviseInput.get(uid)!);
    const t = setTimeout(() => awaitingPostReviseInput.delete(uid), REVISE_WAIT_MS);
    awaitingPostReviseInput.set(uid, t);
    await ctx.reply(
      "Пришлите одним следующим сообщением замечания к черновику. Ждать буду около двенадцати минут. Нейросеть перепишет текст. Любая команда с косой черты отменит ожидание.",
    );
  });

  bot.command("post_discard", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    if (env.contentModerationTelegramUserId == null) {
      await ctx.reply("Модерация через личный чат выключена.");
      return;
    }
    const { releasedRss } = await discardModerationDraft(prisma);
    await ctx.reply(
      releasedRss
        ? "Черновик сброшен. Новость из ленты снова может попасть в очередь."
        : "Черновик сброшен.",
    );
  });

  bot.command("draft_status", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const d = await loadModerationDraft(prisma);
    if (!d || d.bodyText.trim().length < 5) {
      await ctx.reply("Активного черновика нет.");
      return;
    }
    const preview = d.bodyText.length > 400 ? `${d.bodyText.slice(0, 400)}…` : d.bodyText;
    await ctx.reply(
      `Черновик есть (источник: ${d.sourceKind}).\n\n${preview}\n\nЧтобы опубликовать в группе, напишите боту в личку фразу «в атаку». Чтобы попросить правку: /post_revise_begin`,
    );
  });

  bot.use(async (ctx, next) => {
    if (env.contentModerationTelegramUserId == null) return next();

    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();
    if (ctx.chat?.type !== "private") return next();

    const text = msg.text;
    if (text.startsWith("/")) {
      if (awaitingPostReviseInput.has(uid)) {
        clearTimeout(awaitingPostReviseInput.get(uid)!);
        awaitingPostReviseInput.delete(uid);
      }
      return next();
    }

    const okAdmin = await isClubGroupAdmin(ctx.telegram, env, uid);
    if (!okAdmin) return next();

    if (awaitingPostReviseInput.has(uid)) {
      clearTimeout(awaitingPostReviseInput.get(uid)!);
      awaitingPostReviseInput.delete(uid);
      const feedback = text.trim();
      if (!feedback) {
        await ctx.reply("Пустое сообщение — правка отменена.");
        return;
      }
      const draft = await loadModerationDraft(prisma);
      if (!draft || draft.bodyText.trim().length < 5) {
        await ctx.reply("Черновик пропал. Начните заново.");
        return;
      }
      const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
      await ctx.reply("Переписываю черновик по замечаниям…");
      const revised = await reviseClubPost(aiKeys, draft.bodyText, feedback, {
        promptAppend: cfg?.postPromptAppend,
      });
      if (revised.source !== "llm" && revised.source !== "stub") {
        await ctx.reply("Правка не применена. Попробуйте ещё раз или /draft_status.");
        return;
      }
      const revisedText = revised.text;
      const nextKind = draft.sourceKind === "rss" ? "rss" : "revise";
      await saveModerationDraft(prisma, {
        bodyText: revisedText,
        sourceKind: nextKind,
        rssDedupeKey: draft.rssDedupeKey,
        rssFeedUrl: draft.rssFeedUrl,
        rssTitle: draft.rssTitle,
        rssLink: draft.rssLink,
      });
      await sendDraftToModeratorTelegram(
        ctx.telegram,
        env.contentModerationTelegramUserId,
        revisedText,
      );
      await ctx.reply(
        revised.source === "llm"
          ? "Готово. Обновлённый черновик отправлен в личку модератору. Проверьте и напишите «в атаку»."
          : "ИИ недоступен — пришлю заглушку в личку модератору. Проверьте лог сервера.",
      );
      return;
    }

    if (isAttackPhrase(text)) {
      const r = await publishModerationDraft(prisma, ctx.telegram, env);
      if (!r.ok) {
        await ctx.reply(r.reason);
        return;
      }
      await ctx.reply(`Опубликовано в: ${r.label} (${r.chatId}).`);
      return;
    }

    return next();
  });
}
