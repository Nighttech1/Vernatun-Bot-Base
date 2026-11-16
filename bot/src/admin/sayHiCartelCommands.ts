import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { loadBotAddedToChatWelcome } from "../welcomeClubText.js";
import {
  requirePrivateCartelMember,
  requirePrivateCreator,
  loadCartelIds,
  isCartelMember,
  parseTelegramUserIdsFromCommandMessage,
  removeIdsFromCartelList,
} from "./cartelAuth.js";
import { cancelAwaitingQuizMaterialReplaceOnly } from "../quiz/quizMaterialReplaceOnlyWait.js";

const pendingWelcomeEdit = new Map<number, true>();
const pendingNewMemberWelcomeEdit = new Map<number, true>();

/** Снять ожидание текста для /say_hi_setup и /new_member_welcome_setup (например, перед /quiz_prompt_begin). */
export function clearCartelWelcomePendingCaptures(uid: number): void {
  pendingWelcomeEdit.delete(uid);
  pendingNewMemberWelcomeEdit.delete(uid);
}

/**
 * /say_hi_setup — только Картель: приветствие для /say_hi и при добавлении бота в чат.
 * /new_member_welcome_setup — только Картель: шаблон при входе **живого** новичка (HTML, подстановка {mention}).
 * /cartel_set — только создатель: **весь** список id «Картель» (заменить).
 * /cartel_add — только создатель: **добавить** id к списку Картеля.
 * /cartel_del — только создатель (скрытая): **удалить** id из списка Картеля.
 */
export function registerSayHiCartelCommands(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  async function showSetupIntro(ctx: Context): Promise<void> {
    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { clubWelcomeMessageOverride: true },
    });
    const override = row?.clubWelcomeMessageOverride?.trim();
    const effective =
      override && override.length > 0 ? override : loadBotAddedToChatWelcome();
    const source =
      override && override.length > 0
        ? "сейчас сохранённый в боте текст (перекрывает файл на сервере)."
        : "сейчас текст из файла «Start message about bot» или заглушка, если файла нет.";
    const preview =
      effective.length > 3500 ? `${effective.slice(0, 3500)}\n\n… (ещё ${effective.length - 3500} символов)` : effective;
    await ctx.reply(
      `Текущее приветствие для <b>/say_hi</b> и при добавлении бота в чат (${effective.length} символов).\n` +
        `${source}\n\n` +
        "────────\n" +
        preview +
        "\n────────\n\n" +
        "Отправьте следующим одним сообщением новый текст — сохраню его в боте.\n" +
        "Про приветствие при входе <b>живого участника</b> в группу — команда /new_member_welcome_setup\n\n" +
        "Отмена: /say_hi_setup_cancel",
      { parse_mode: "HTML" },
    );
  }

  async function showNewMemberWelcomeIntro(ctx: Context): Promise<void> {
    const row = await prisma.contentConfig.findUnique({
      where: { id: 1 },
      select: { newMemberWelcomeMessageOverride: true },
    });
    const custom = row?.newMemberWelcomeMessageOverride?.trim();
    const source = custom
      ? `сейчас свой шаблон (${custom.length} символов), parse_mode=HTML, обязательно используйте подстановку <code>{mention}</code> — сюда попадёт @username или ссылка на человека.`
      : "сейчас случайная фраза из файла <code>bot/welcome/new_member_welcome_messages</code> плюс упоминание новичка; если файла нет — встроенный текст бота с вопросом «или/или».";
    const preview = custom
      ? custom.length > 3200
        ? `${custom.slice(0, 3200)}\n\n…`
        : custom
      : "(встроенный текст — см. код welcomeNewMembers; чтобы увидеть вживую, зайдите тестовым аккаунтом.)";
    await ctx.reply(
      `Приветствие при входе <b>нового живого участника</b> в клубный чат.\n${source}\n\n` +
        "────────\n" +
        preview +
        "\n────────\n\n" +
        "Следующим сообщением пришлите <b>HTML</b>-шаблон целиком (или слово <b>сброс</b> — снова встроенный текст).\n" +
        "Отмена без сохранения: /new_member_welcome_setup_cancel",
      { parse_mode: "HTML" },
    );
  }

  bot.command(["say_hi_setup", "say_hi_config"], async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    cancelAwaitingQuizMaterialReplaceOnly(uid);
    pendingWelcomeEdit.set(uid, true);
    pendingNewMemberWelcomeEdit.delete(uid);
    await showSetupIntro(ctx);
  });

  bot.command("say_hi_setup_cancel", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    pendingWelcomeEdit.delete(uid);
    await ctx.reply("Отменено. Текст приветствия /say_hi не менялся.");
  });

  bot.command("new_member_welcome_setup", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    cancelAwaitingQuizMaterialReplaceOnly(uid);
    pendingNewMemberWelcomeEdit.set(uid, true);
    pendingWelcomeEdit.delete(uid);
    await showNewMemberWelcomeIntro(ctx);
  });

  bot.command("new_member_welcome_setup_cancel", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;
    pendingNewMemberWelcomeEdit.delete(uid);
    await ctx.reply("Отменено. Шаблон приветствия новичка не менялся.");
  });

  bot.command("cartel_set", async (ctx) => {
    if (!(await requirePrivateCreator(ctx, env))) return;
    const msg = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const ids = parseTelegramUserIdsFromCommandMessage(msg, "cartel_set");
    if (ids.length === 0) {
      const cur = await loadCartelIds(prisma);
      await ctx.reply(
        `Сейчас в «Картель» записано id: ${cur.length ? cur.join(", ") : "(пусто — доступ только у создателя)"}.\n\n` +
          "Чтобы **полностью заменить** список:\n/cartel_set 123456789 987654321\n" +
          "Чтобы **добавить** людей к текущему списку:\n/cartel_add 123456789",
      );
      return;
    }
    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        cartelAdminTgIdsJson: ids,
      },
      update: { cartelAdminTgIdsJson: ids },
    });
    await ctx.reply(`Сохранено. «Картель» (полная замена): ${ids.join(", ")} (${ids.length} человек).`);
  });

  bot.command("cartel_add", async (ctx) => {
    if (!(await requirePrivateCreator(ctx, env))) return;
    const msg = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const add = parseTelegramUserIdsFromCommandMessage(msg, "cartel_add");
    if (add.length === 0) {
      const cur = await loadCartelIds(prisma);
      await ctx.reply(
        `Текущий «Картель»: ${cur.length ? cur.join(", ") : "(пусто)"}.\n\n` +
          "Добавьте id через пробел или запятую:\n/cartel_add 123456789 987654321",
      );
      return;
    }
    const cur = await loadCartelIds(prisma);
    const merged = [...new Set([...cur, ...add])].sort((a, b) => a - b);
    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: { id: 1, cartelAdminTgIdsJson: merged },
      update: { cartelAdminTgIdsJson: merged },
    });
    const added = add.filter((id) => !cur.includes(id));
    await ctx.reply(
      `Готово. Добавлено id: ${added.length ? added.join(", ") : "(все уже были в списке)"}\n` +
        `Полный список Картеля (${merged.length}): ${merged.join(", ")}.`,
    );
  });

  bot.command("cartel_del", async (ctx) => {
    if (!(await requirePrivateCreator(ctx, env))) return;
    const msg = ctx.message && "text" in ctx.message ? ctx.message.text : "";
    const del = parseTelegramUserIdsFromCommandMessage(msg, "cartel_del");
    if (del.length === 0) {
      const cur = await loadCartelIds(prisma);
      await ctx.reply(
        `Скрытая команда удаления из «Картель».\n\n` +
          `Текущий список: ${cur.length ? cur.join(", ") : "(пусто)"}.\n\n` +
          "Удалить id:\n/cartel_del 123456789 987654321",
      );
      return;
    }
    const cur = await loadCartelIds(prisma);
    const { next, removed } = removeIdsFromCartelList(cur, del);
    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: { id: 1, cartelAdminTgIdsJson: next },
      update: { cartelAdminTgIdsJson: next },
    });
    await ctx.reply(
      `Удалено из «Картель»: ${removed.length ? removed.join(", ") : "(этих id не было в списке)"}\n` +
        `Осталось (${next.length}): ${next.length ? next.join(", ") : "(пусто — доступ только у создателя из .env)"}.`,
    );
  });

  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== "private") return next();
    const uid = ctx.from?.id;
    if (uid == null) return next();

    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return next();
    const t = msg.text.trim();

    if (pendingNewMemberWelcomeEdit.has(uid)) {
      if (t.startsWith("/")) {
        if (t.toLowerCase().startsWith("/new_member_welcome_setup_cancel")) return next();
        return next();
      }
      if (!(await isCartelMember(prisma, env, uid))) {
        pendingNewMemberWelcomeEdit.delete(uid);
        return next();
      }
      if (/^сброс$/i.test(t) || t === "-" || /^default$/i.test(t)) {
        await prisma.contentConfig.update({
          where: { id: 1 },
          data: { newMemberWelcomeMessageOverride: null },
        });
        pendingNewMemberWelcomeEdit.delete(uid);
        await ctx.reply("Сброшено — снова встроенное приветствие новичка.");
        return;
      }
      if (t.length === 0) {
        await ctx.reply("Пустой текст. Пришлите HTML с {mention} или /new_member_welcome_setup_cancel.");
        return;
      }
      if (!/\{mention\}/i.test(t)) {
        await ctx.reply("В шаблоне нет {mention} — без подстановки имени новичка не отправлю. Добавьте {mention} и пришлите снова.");
        return;
      }
      await prisma.contentConfig.upsert({
        where: { id: 1 },
        create: { id: 1, newMemberWelcomeMessageOverride: t },
        update: { newMemberWelcomeMessageOverride: t },
      });
      pendingNewMemberWelcomeEdit.delete(uid);
      await ctx.reply(`Сохранено. Приветствие новичка: ${t.length} символов. Проверка: /new_member_welcome_setup`);
      return;
    }

    if (!pendingWelcomeEdit.has(uid)) return next();

    if (t.startsWith("/")) {
      if (t.split(/\s+/)[0]?.toLowerCase().startsWith("/say_hi_setup_cancel")) return next();
      return next();
    }

    if (!(await isCartelMember(prisma, env, uid))) {
      pendingWelcomeEdit.delete(uid);
      return next();
    }

    if (t.length === 0) {
      await ctx.reply("Пустой текст не сохраняю. Пришлите непустое сообщение или /say_hi_setup_cancel.");
      return;
    }

    await prisma.contentConfig.upsert({
      where: { id: 1 },
      create: {
        id: 1,
        clubWelcomeMessageOverride: t,
      },
      update: { clubWelcomeMessageOverride: t },
    });
    pendingWelcomeEdit.delete(uid);
    await ctx.reply(`Сохранено. Новое приветствие для /say_hi: ${t.length} символов. Проверка: /say_hi_setup`);
  });
}
