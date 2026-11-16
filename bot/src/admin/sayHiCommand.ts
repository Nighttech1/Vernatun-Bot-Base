import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";
import { isUserAdminOfChat } from "./privateAuth.js";
import { requirePrivateCartelMember } from "./cartelAuth.js";
import { isWelcomeStubText } from "../welcomeClubText.js";
import { resolveClubWelcomePlainText } from "../welcomeResolve.js";

/**
 * В личке: админ рассылает в клубные чаты приветствие (из бота или файла «Start message about bot»).
 */
export function registerSayHiCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command(["say_hi", "sayhi"], async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    const text = await resolveClubWelcomePlainText(prisma);
    if (isWelcomeStubText(text)) {
      await ctx.reply(
        "Текст приветствия не настроен (файл пустой или не найден). Сохраните текст в «Start message about bot» в корне проекта, задеплойте бота и попробуйте снова.",
      );
      return;
    }

    const targets: string[] = [];
    if (await isUserAdminOfChat(ctx.telegram, env.testChatId, uid)) {
      targets.push(env.testChatId);
    }
    if (env.mainChatId && (await isUserAdminOfChat(ctx.telegram, env.mainChatId, uid))) {
      if (!targets.includes(env.mainChatId)) targets.push(env.mainChatId);
    }

    if (targets.length === 0) {
      await ctx.reply(
        "Ни в тестовой, ни в основной группе клуба не подтверждены ваши права администратора — отправить некуда.",
      );
      return;
    }

    const lines: string[] = [];
    for (const chatId of targets) {
      try {
        const tidOpts = postThreadOptsForChat(String(chatId), env);
        await ctx.telegram.sendMessage(chatId, text, tidOpts);
        lines.push(`✓ Чат ${chatId} — сообщение отправлено.`);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        lines.push(`✗ Чат ${chatId}: ${msg}`);
      }
    }

    await ctx.reply(
      `Готово. Разослано приветствие (${text.length} символов).\n\n${lines.join("\n")}\n\nКоманды: /say_hi или /sayhi`,
    );
  });
}
