import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { isCartelMember } from "../admin/cartelAuth.js";

export async function isForumTopicCommandGateEnabled(prisma: PrismaClient): Promise<boolean> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { forumTopicCommandGate: true },
  });
  return row?.forumTopicCommandGate ?? false;
}

/**
 * Кнопка в личке: включить/выключить строгий режим (команды только в темах из forum-topic-commands.txt).
 * Регистрировать **до** registerCartelTapDispatcher (callback tap_forum_gate).
 */
export function registerForumGateTapHandler(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.action("tap_forum_gate", async (ctx) => {
    const from = ctx.from;
    const msg = ctx.callbackQuery?.message;
    const chat = ctx.chat ?? (msg && typeof msg === "object" && "chat" in msg ? msg.chat : undefined);

    if (!from) {
      await ctx.answerCbQuery().catch(() => {});
      return;
    }
    if (!chat || chat.type !== "private") {
      await ctx.answerCbQuery("Только в личке с ботом.").catch(() => {});
      return;
    }
    if (!(await isCartelMember(prisma, env, from.id))) {
      await ctx.answerCbQuery("Только для участников Картеля.").catch(() => {});
      return;
    }

    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { forumTopicCommandGate: true },
    });
    const next = !(row?.forumTopicCommandGate ?? false);
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { forumTopicCommandGate: next },
    });

    await ctx
      .answerCbQuery(next ? "Строгие темы: ВКЛ" : "Строгие темы: ВЫКЛ")
      .catch(() => {});

    await ctx
      .reply(
        next
          ? "Включено: в форум-группе команды выполняются только в темах, перечисленных в файле forum-topic-commands.txt (название темы = секция [ … ]). Ответы бота по-прежнему приходят в ту же ветку, откуда вы написали.\n\nЛичные сообщения с ботом не ограничиваются."
          : "Выключено: в форум-группе команды можно вызывать из любой темы; ответы остаются в той же теме (не уходят в «Все сообщения»). Файл forum-topic-commands.txt при этом не проверяется.\n\nЛичные сообщения с ботом работают как обычно.",
      )
      .catch(() => {});
  });
}
