import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { invalidateChatRoutingCache, type BotListenMode } from "../runtimeTracked.js";
import { requirePrivateCartelMember } from "./cartelAuth.js";

function parseListenArg(arg: string): BotListenMode | null {
  const a = arg.trim().toLowerCase();
  if (a === "all" || a === "олл" || a === "всё" || a === "все") return "all";
  if (a === "both" || a === "оба") return "both";
  if (a === "test_only" || a === "test" || a === "тест") return "test_only";
  if (a === "main_only" || a === "main" || a === "основной") return "main_only";
  return null;
}

function labelMode(m: BotListenMode): string {
  if (m === "all") {
    return "все цели анонсов (тест + основной + канал); в чатах слушает тест и основной";
  }
  if (m === "test_only") return "только тестовый чат";
  if (m === "main_only") return "только основной чат";
  return "основной чат + канал для анонсов; слушает тест и основной";
}

export function registerBotListenCommands(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("bot_listen", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const raw =
      ctx.message && "text" in ctx.message
        ? ctx.message.text.replace(/^\/bot_listen(?:@\S+)?\s*/i, "").trim()
        : "";

    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { botListenMode: true },
    });
    const modeRaw = (row?.botListenMode ?? "both").toLowerCase();
    const modeNow: BotListenMode =
      modeRaw === "all"
        ? "all"
        : modeRaw === "test_only"
          ? "test_only"
          : modeRaw === "main_only"
            ? "main_only"
            : "both";

    if (!raw) {
      await ctx.reply(
        "Переключение: в каких **группах** бот обрабатывает сообщения (драмы, игры, приветствия) и **куда уходят анонсы встреч**.\n\n" +
          `Сейчас режим: ${labelMode(modeNow)}\n\n` +
          "Команды:\n" +
          "/bot_listen both — анонсы: **основной чат + канал**; слушает тест и основной\n" +
          "/bot_listen all — анонсы: **тест + основной + канал**\n" +
          "/bot_listen test — только тестовый чат\n" +
          "/bot_listen main — только основной чат\n\n" +
          "Канал задаётся в TELEGRAM_CHANNEL_ID (например @mosarmclub).",
      );
      return;
    }

    const next = parseListenArg(raw.split(/\s+/)[0] ?? "");
    if (!next) {
      await ctx.reply(
        "Не понял. Укажите: both, all, test или main (можно: оба, олл, тест, основной).",
      );
      return;
    }

    const dbVal =
      next === "all"
        ? "all"
        : next === "both"
          ? "both"
          : next === "test_only"
            ? "test_only"
            : "main_only";
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { botListenMode: dbVal, mainChatPaused: false },
    });
    invalidateChatRoutingCache();
    await ctx.reply(`Сохранено: бот обрабатывает сообщения в ${labelMode(next)}.`);
  });
}
