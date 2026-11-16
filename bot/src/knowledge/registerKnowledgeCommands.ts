import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateCartelMember } from "../admin/cartelAuth.js";
import {
  appendKnowledgeFacts,
  appendKnowledgeWords,
  ensureKnowledgeFiles,
} from "./knowledgeMemory.js";

type AwaitMode = "facts" | "words";
const awaitingKnowledgeBaseInput = new Map<number, AwaitMode>();

/**
 * База знаний (markdown-файлы) — без публикации вопросов в чат.
 * Публикация учебных карточек: /draft_vocab (модуль 2).
 */
export function registerKnowledgeCommands(
  bot: Telegraf,
  _prisma: PrismaClient,
  env: EnvShape,
): void {
  void ensureKnowledgeFiles();

  bot.command("knowledge_base", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, _prisma, env))) return;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return;
    const parts = msg.text.trim().split(/\s+/);
    const sub = (parts[1] ?? "").toLowerCase();

    if (sub !== "facts" && sub !== "words") {
      await ctx.reply(
        "Использование:\n" +
          "/knowledge_base facts — следующим сообщением добавить текст в базу фактов\n" +
          "/knowledge_base words — следующим сообщением добавить пары «армянский — русский»\n\n" +
          "Вопросы в чат больше не публикуются. Учебные карточки: /draft_vocab → «Загрузить файл MD со словами».",
      );
      return;
    }

    awaitingKnowledgeBaseInput.set(ctx.from!.id, sub);
    await ctx.reply(
      sub === "facts"
        ? "Режим facts: отправьте следующим сообщением текст. Команда с / отменяет ожидание."
        : "Режим words: пары `армянский — русский`, по одной на строку. Команда с / отменяет ожидание.",
    );
  });

  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();
    if (ctx.chat?.type !== "private") return next();
    if (!awaitingKnowledgeBaseInput.has(uid)) return next();

    const text = msg.text.trim();
    if (text.startsWith("/")) {
      awaitingKnowledgeBaseInput.delete(uid);
      return next();
    }

    const mode = awaitingKnowledgeBaseInput.get(uid);
    awaitingKnowledgeBaseInput.delete(uid);
    if (mode === "facts") {
      const added = await appendKnowledgeFacts(text);
      await ctx.reply(`Готово. В knowledge-facts.md добавлено ${added} символов.`);
      return;
    }
    if (mode === "words") {
      const added = await appendKnowledgeWords(text);
      await ctx.reply(`Готово. В knowledge-words.md добавлено ${added} символов.`);
      return;
    }
    return next();
  });
}
