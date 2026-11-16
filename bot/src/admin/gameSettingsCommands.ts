import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateClubAdmin } from "./privateAuth.js";
import { parseGameLlmDifficulty } from "../games/gameLlmDifficulty.js";
import {
  effectiveGameBehaviorPrompt,
  effectiveGameGenerationPrompt,
  gameDifficultyDescriptionForHelp,
  resolveGameBroadcastTarget,
  type GameConfigSlice,
} from "../games/gameSettingsResolve.js";
import { formatBroadcastTargetsHint, resolveBroadcastTargets } from "../content/targetChat.js";
import { awaitingPostPromptInput } from "./contentPanel.js";

const PROMPT_WAIT_MS = 10 * 60 * 1000;

const awaitingGameGenPromptInput = new Map<number, NodeJS.Timeout>();
const awaitingGameBehPromptInput = new Map<number, NodeJS.Timeout>();

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

async function loadGameCfg(prisma: PrismaClient): Promise<GameConfigSlice> {
  return prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: {
      gamesRouteTestOnly: true,
      gameLlmGenerationPromptOverride: true,
      gameLlmBehaviorPromptOverride: true,
      gameLlmDifficultyOverride: true,
    },
  });
}

/** Перехват текста после /game_prompt_begin и /game_behavior_begin (только личка). */
export function registerGameSettingsTextCapture(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();
    const text = msg.text;

    if (text.startsWith("/")) {
      if (awaitingGameGenPromptInput.has(uid)) {
        clearTimeout(awaitingGameGenPromptInput.get(uid)!);
        awaitingGameGenPromptInput.delete(uid);
      }
      if (awaitingGameBehPromptInput.has(uid)) {
        clearTimeout(awaitingGameBehPromptInput.get(uid)!);
        awaitingGameBehPromptInput.delete(uid);
      }
      return next();
    }

    const inGen = awaitingGameGenPromptInput.has(uid);
    const inBeh = awaitingGameBehPromptInput.has(uid);
    if (!inGen && !inBeh) return next();

    if (ctx.chat?.type !== "private") {
      if (inGen) {
        clearTimeout(awaitingGameGenPromptInput.get(uid)!);
        awaitingGameGenPromptInput.delete(uid);
      }
      if (inBeh) {
        clearTimeout(awaitingGameBehPromptInput.get(uid)!);
        awaitingGameBehPromptInput.delete(uid);
      }
      return next();
    }

    if (awaitingPostPromptInput.has(uid)) return next();

    if (inGen) {
      clearTimeout(awaitingGameGenPromptInput.get(uid)!);
      awaitingGameGenPromptInput.delete(uid);
    } else if (inBeh) {
      clearTimeout(awaitingGameBehPromptInput.get(uid)!);
      awaitingGameBehPromptInput.delete(uid);
    }

    if (!(await requirePrivateClubAdmin(ctx, env))) return;

    const trimmed = text.trim();
    if (!trimmed) {
      await ctx.reply("Пустой текст — не сохраняю.");
      return;
    }

    if (inGen) {
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { gameLlmGenerationPromptOverride: trimmed.slice(0, 6000) },
      });
      await ctx.reply("Промпт генерации игр сохранён в боте (до 6000 симв.). Он заменяет PROMPT_GENERATION_QUESTION для игр. Сброс: /game_prompt_clear");
      return;
    }

    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { gameLlmBehaviorPromptOverride: trimmed.slice(0, 4000) },
    });
    await ctx.reply("Стиль реплик для игр сохранён (до 4000 симв.). Заменяет PROMPT_BOT_BEHAVIOR в играх. Сброс: /game_behavior_clear");
  });
}

export function registerGameSettingsCommands(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("game_settings", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await ctx.reply(
      "⚙️ Настройки игр с нейросетью (только личное переписывание с ботом, только администратор клуба)\n\n" +
        "/game_prompt — посмотреть текст подсказки для нейросети: что именно генерировать в играх\n" +
        "/game_prompt_begin — следующим сообщением прислать новый текст подсказки (он подменяет значение из файла настроек на сервере)\n" +
        "/game_prompt_clear — снова использовать тематику только из файла настроек на сервере\n\n" +
        "/game_behavior — как бот формулирует реплики в играх\n" +
        "/game_behavior_begin — следующим сообщением задать стиль реплик (подменяет значение из файла настроек)\n" +
        "/game_behavior_clear — вернуть стиль из файла настроек\n\n" +
        "/game_difficulty — какая сейчас сложность заданий\n" +
        "/game_difficulty easy или normal или hard — сохранить сложность в боте; /game_difficulty env — брать сложность только из файла настроек\n\n" +
        "/game_chat — куда бот отправляет игры в рабочем режиме на сервере\n" +
        "/game_chat test — принудительно только в тестовый чат клуба\n" +
        "/game_chat auto — как обычно: без принудления «только тест» игры следуют тому же маршруту, что посты и викторины (см. BROADCAST_CHAT_MODE и NODE_ENV в .env)\n\n" +
        "При локальной отладке режим «тест» не меняет чат: и так используется тестовый чат.",
    );
  });

  bot.command("game_prompt", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfg(prisma);
    const eff = effectiveGameGenerationPrompt(env.promptGenerationQuestion, cfg?.gameLlmGenerationPromptOverride);
    const src = cfg?.gameLlmGenerationPromptOverride?.trim()
      ? "сохранено в боте (перекрывает файл настроек для игр)"
      : "из файла настроек на сервере (параметр генерации вопросов для игр)";
    const body = eff?.trim() ? (eff.length > 900 ? `${eff.slice(0, 900)}…` : eff) : "(пусто)";
    await ctx.reply(
      `Подсказка для нейросети, из которой строятся игры (${src}):\n\n${escapeHtml(body)}\n\nИзменить: /game_prompt_begin\nСбросить: /game_prompt_clear`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("game_prompt_begin", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const uid = ctx.from!.id;
    if (awaitingGameGenPromptInput.has(uid)) clearTimeout(awaitingGameGenPromptInput.get(uid)!);
    const t = setTimeout(() => awaitingGameGenPromptInput.delete(uid), PROMPT_WAIT_MS);
    awaitingGameGenPromptInput.set(uid, t);
    await ctx.reply(
      "Пришлите одним следующим сообщением текст подсказки для нейросети: тематика вопросов, слов, викторин. Ждать ввод буду до десяти минут. Любая команда, начинающаяся с косой черты, отменит ожидание.",
    );
  });

  bot.command("game_prompt_clear", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await prisma.contentConfig.update({ where: { id: 1 }, data: { gameLlmGenerationPromptOverride: null } });
    await ctx.reply(
      "Подсказка для генерации игр сброшена — снова используется значение из файла настроек на сервере.",
    );
  });

  bot.command("game_behavior", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfg(prisma);
    const eff = effectiveGameBehaviorPrompt(env.promptBotBehavior, cfg?.gameLlmBehaviorPromptOverride);
    const src = cfg?.gameLlmBehaviorPromptOverride?.trim()
      ? "сохранено в боте"
      : "из файла настроек на сервере (стиль поведения бота)";
    const body = eff?.trim() ? (eff.length > 900 ? `${eff.slice(0, 900)}…` : eff) : "(пусто)";
    await ctx.reply(
      `Стиль реплик в играх (${src}):\n\n${escapeHtml(body)}\n\nПравка: /game_behavior_begin\nСброс: /game_behavior_clear`,
      { parse_mode: "HTML" },
    );
  });

  bot.command("game_behavior_begin", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const uid = ctx.from!.id;
    if (awaitingGameBehPromptInput.has(uid)) clearTimeout(awaitingGameBehPromptInput.get(uid)!);
    const t = setTimeout(() => awaitingGameBehPromptInput.delete(uid), PROMPT_WAIT_MS);
    awaitingGameBehPromptInput.set(uid, t);
    await ctx.reply(
      "Пришлите одним сообщением, каким тоном бот должен отвечать в играх. Ждать ввод буду до десяти минут. Любая команда с косой черты отменит ожидание.",
    );
  });

  bot.command("game_behavior_clear", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    await prisma.contentConfig.update({ where: { id: 1 }, data: { gameLlmBehaviorPromptOverride: null } });
    await ctx.reply("Стиль реплик для игр сброшен — снова берётся из файла настроек на сервере.");
  });

  bot.command("game_difficulty", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfg(prisma);
    const arg = ctx.message && "text" in ctx.message ? ctx.message.text.replace(/^\/game_difficulty\s*/i, "").trim() : "";
    if (!arg) {
      await ctx.reply(
        `${gameDifficultyDescriptionForHelp(env, cfg)}\n\n` +
          "Задать: /game_difficulty easy, normal, hard или very_hard\n" +
          "Вернуться к файлу настроек: /game_difficulty env",
      );
      return;
    }
    if (arg.toLowerCase() === "env" || arg.toLowerCase() === "from_env") {
      await prisma.contentConfig.update({ where: { id: 1 }, data: { gameLlmDifficultyOverride: null } });
      await ctx.reply("Сложность игр снова берётся только из файла настроек на сервере.");
      return;
    }
    try {
      const d = parseGameLlmDifficulty(arg);
      await prisma.contentConfig.update({
        where: { id: 1 },
        data: { gameLlmDifficultyOverride: d },
      });
      await ctx.reply(
        `Сохранено: сложность игр «${d}» (значение хранится в боте и перекрывает файл настроек, пока не выполните /game_difficulty env).`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await ctx.reply(`Не понял: ${msg}\nИспользуйте: easy, normal, hard, very_hard или env.`);
    }
  });

  bot.command("game_chat", async (ctx) => {
    if (!(await requirePrivateClubAdmin(ctx, env))) return;
    const cfg = await loadGameCfg(prisma);
    const arg = ctx.message && "text" in ctx.message ? ctx.message.text.replace(/^\/game_chat\s*/i, "").trim().toLowerCase() : "";

    if (arg === "test" || arg === "тест") {
      await prisma.contentConfig.update({ where: { id: 1 }, data: { gamesRouteTestOnly: true } });
      await ctx.reply(
        "Включено: на рабочем сервере игры «Сто к одному», «Поле чудес» и серии Джана из личного чата уходят только в тестовый чат клуба.\n" +
          "При отладке на компьютере это ничего не меняет: и так используется тестовый чат.\n" +
          "Вернуть обычную логику: /game_chat auto",
      );
      return;
    }
    if (arg === "auto" || arg === "обычно" || arg === "main") {
      await prisma.contentConfig.update({ where: { id: 1 }, data: { gamesRouteTestOnly: false } });
      await ctx.reply(
        "Включён обычный маршрут: при отладке — в тестовый чат, на рабочем сервере — в основной чат клуба, если он задан в настройках.",
      );
      return;
    }

    const forcedTest = Boolean(cfg?.gamesRouteTestOnly);
    const target = resolveGameBroadcastTarget(env, cfg);
    const contentRoute = formatBroadcastTargetsHint(resolveBroadcastTargets(env));
    let lines =
      `Сейчас принудительно слать игры только в тестовый чат на рабочем сервере: ${forcedTest ? "да" : "нет"}.\n` +
      `Куда сейчас уходят игры: ${target ? `${target.label} (номер чата ${target.chatId})` : "нигде — на рабочем сервере не задан основной чат в настройках"}\n` +
      `Маршрут постов/викторин (для сравнения): ${contentRoute}\n`;
    lines +=
      "\nЧтобы включить принудительно тестовый чат на рабочем сервере, отправьте: /game_chat test\n" +
      "Чтобы вернуть обычную логику: /game_chat auto";
    await ctx.reply(lines);
  });
}
