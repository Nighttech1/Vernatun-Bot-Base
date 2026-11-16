import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { generateUniqueClubPost } from "../content/generateClubPost.js";
import {
  extractHttpUrlsFromText,
  normalizeRssFeedUrl,
  parseRssFeedUrls,
  pickNextUnpostedItem,
  type RssItemDraft,
} from "../content/rssService.js";
import { formatBroadcastTargetsHint, resolveBroadcastTargets } from "../content/targetChat.js";
import { runContentSchedulerTick, type SchedulerDeps } from "../content/scheduler.js";
import {
  hasPendingModerationDraft,
  loadModerationDraft,
  saveModerationDraft,
  sendDraftToModeratorTelegram,
} from "../content/moderationPublish.js";
import { rememberPublishedPostFingerprint } from "../content/postFingerprint.js";
import { recordRssSmmFilterSkip } from "../content/rssSmmFilterSkip.js";
import type { GeneratedPost } from "../content/generateClubPost.js";
import { isClubGroupAdmin } from "./privateAuth.js";
import { requirePrivateCartelMember } from "./cartelAuth.js";
import { buildAiKeys } from "../llm/keys.js";
import { postThreadOptsForChat } from "../games/gameThreadRouting.js";

const PROMPT_WAIT_MS = 10 * 60 * 1000;

/** Пользователи, ожидающие ввода доп. промпта (следующее текстовое сообщение). */
export const awaitingPostPromptInput = new Map<number, NodeJS.Timeout>();

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Перехват обычного текста после /post_prompt_begin. Ставить в стек до обработчиков команд. */
export function registerPostPromptCapture(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const msg = ctx.message;
    if (!msg || !("text" in msg) || uid == null) return next();
    const text = msg.text;

    if (text.startsWith("/")) {
      if (awaitingPostPromptInput.has(uid)) {
        clearTimeout(awaitingPostPromptInput.get(uid)!);
        awaitingPostPromptInput.delete(uid);
      }
      return next();
    }

    if (!awaitingPostPromptInput.has(uid)) return next();

    if (ctx.chat?.type !== "private") {
      clearTimeout(awaitingPostPromptInput.get(uid)!);
      awaitingPostPromptInput.delete(uid);
      return next();
    }

    clearTimeout(awaitingPostPromptInput.get(uid)!);
    awaitingPostPromptInput.delete(uid);

    const ok = await isClubGroupAdmin(ctx.telegram, env, uid);
    if (!ok) {
      await ctx.reply("Нужны права администратора в тестовой или основной группе клуба.");
      return;
    }

    const trimmed = text.trim();
    if (!trimmed) {
      await ctx.reply("Пустой текст — сброс.");
      return;
    }

    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { postPromptAppend: trimmed.slice(0, 3500) },
    });
    await ctx.reply(
      "Дополнительные инструкции для нейросети сохранены (не больше 3500 символов). Проверить можно командой /content_demo",
    );
  });
}

export function registerContentPanel(
  bot: Telegraf,
  prisma: PrismaClient,
  env: EnvShape,
  getSchedulerDeps: () => SchedulerDeps,
): void {
  bot.command("content_panel", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ctx.reply(
      "Панель контента (только личное переписывание с ботом)\n\n" +
        "/post_prompt — посмотреть дополнительные инструкции для нейросети\n" +
        "/post_prompt_begin — следующим сообщением прислать дополнительные инструкции для нейросети\n" +
        "/post_prompt_clear — удалить эти дополнительные инструкции\n" +
        "/posts_per_day и число — сколько автоматических постов в сутки (от 1 до 12), хранится в базе данных бота\n" +
        "/rss_list — список лент новостей\n" +
        "/rss_add — добавить одну или несколько лент (адреса в одном сообщении, с новой строки или через пробел)\n" +
        "/rss_del и номер — удалить ленту по номеру из списка\n" +
        "/rss_fetch — один раз обойти все ленты без ожидания таймера планировщика\n" +
        "/content_demo — пробный пост из ленты (каждый раз другая новость, которую демо ещё не показывало)\n" +
        "/demo_seen_reset — обнулить историю демо и отброшенные материалы соцсетей (очередь начнётся заново)\n" +
        "/post_revise_begin — замечание к черновику: нейросеть перепишет текст (если в настройках включена модерация в личном чате)\n" +
        "/draft_status — есть ли сейчас черновик поста\n" +
        "/post_discard — удалить черновик без публикации в группе\n\n" +
        "Анонсы встреч (префлайт): /draft_post\n" +
        "Учебная карточка: «🎓 Карточка слов» или /draft_vocab → одна картинка, 4 слова и 4 фразы по опубликованному анонсу; генерация через подписку ChatGPT, публикация после одобрения.\n\n" +
        "Если в настройках указан номер модератора в Telegram: черновик уходит ему в личный чат; чтобы опубликовать в группе, модератор пишет боту фразу «в атаку».\n\n" +
        "Участникам в клубном чате: /stats — карточка с полоской прогресса, /top — таблица лидеров по драмам и по джану.\n\n" +
        "В базовой подсказке для нейросети заложен запрет: не поднимать темы политики и религии.",
    );
  });

  bot.command("post_prompt", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const append = cfg?.postPromptAppend?.trim() ?? "";
    const preview = !append
      ? "(пусто)"
      : append.length > 800
        ? `${append.slice(0, 800)}…`
        : append;
    await ctx.reply(
      `Дополнительные инструкции для нейросети:\n\n${escapeHtml(preview)}\n\n` +
        "Изменить: /post_prompt_begin\nСбросить: /post_prompt_clear",
      { parse_mode: "HTML" },
    );
  });

  bot.command("post_prompt_begin", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from!.id;
    if (awaitingPostPromptInput.has(uid)) clearTimeout(awaitingPostPromptInput.get(uid)!);
    const t = setTimeout(() => awaitingPostPromptInput.delete(uid), PROMPT_WAIT_MS);
    awaitingPostPromptInput.set(uid, t);
    await ctx.reply(
      "Пришлите одним следующим сообщением дополнительные инструкции для нейросети. Ждать буду до десяти минут. Любая команда с косой черты отменит ожидание.",
    );
  });

  bot.command("post_prompt_clear", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await prisma.contentConfig.update({ where: { id: 1 }, data: { postPromptAppend: null } });
    await ctx.reply("Дополнительные инструкции для нейросети сброшены.");
  });

  bot.command("posts_per_day", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const arg = ctx.message.text.replace(/^\/posts_per_day\s*/i, "").trim();
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    if (!arg) {
      await ctx.reply(`Сейчас: ${cfg?.postsPerDay ?? "?"} постов за сутки (как настроен планировщик).`);
      return;
    }
    const n = parseInt(arg, 10);
    if (Number.isNaN(n) || n < 1 || n > 12) {
      await ctx.reply("Укажите число от 1 до 12, например: /posts_per_day 2");
      return;
    }
    await prisma.contentConfig.update({ where: { id: 1 }, data: { postsPerDay: n } });
    await ctx.reply(`Сохранено: ${n} постов/сутки.`);
  });

  bot.command("rss_list", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const feeds = parseRssFeedUrls(cfg?.rssFeedsJson);
    if (feeds.length === 0) {
      await ctx.reply(
        "Лент новостей пока нет. Добавьте их командой /rss_add и ниже перечислите адреса (можно много в одном сообщении).",
      );
      return;
    }
    const lines = feeds.map((u, i) => `${i + 1}. ${u}`);
    await ctx.reply(lines.join("\n"));
  });

  bot.command("rss_add", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const raw = ctx.message.text.replace(/^\/rss_add(?:@\S+)?\s*/i, "").trim();
    const urls = extractHttpUrlsFromText(raw);
    if (urls.length === 0) {
      await ctx.reply(
        "Укажите один или несколько адресов страниц (они начинаются с http:// или https://).\n" +
          "Лучше сразу дать адрес самой ленты новостей. Можно дать и главную страницу сайта: бот попробует сам найти ссылку на ленту.\n" +
          "Несколько адресов можно в одном сообщении: каждый с новой строки или через пробел.\n\n" +
          "Пример:\n" +
          "/rss_add\n" +
          "https://site1.org/feed.xml\n" +
          "https://site2.org/",
      );
      return;
    }
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const feeds = parseRssFeedUrls(cfg?.rssFeedsJson);
    const existingKeys = new Set<string>();
    for (const f of feeds) {
      const k = normalizeRssFeedUrl(f);
      if (k) existingKeys.add(k);
    }
    const added: string[] = [];
    let skippedDup = 0;
    for (const href of urls) {
      if (existingKeys.has(href)) {
        skippedDup += 1;
        continue;
      }
      existingKeys.add(href);
      added.push(href);
    }
    if (added.length === 0) {
      await ctx.reply(
        skippedDup > 0
          ? `Все указанные адреса (${skippedDup} штук) уже есть в списке. Посмотреть список: /rss_list`
          : "Нечего добавить.",
      );
      return;
    }
    feeds.push(...added);
    await prisma.contentConfig.update({ where: { id: 1 }, data: { rssFeedsJson: feeds } });
    let msg = `Добавлено лент: ${added.length}. Всего в списке: ${feeds.length}.`;
    if (skippedDup > 0) msg += `\nУже были в списке (пропущено): ${skippedDup}.`;
    await ctx.reply(msg);
  });

  bot.command("rss_del", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const arg = ctx.message.text.replace(/^\/rss_del\s*/i, "").trim();
    const idx = parseInt(arg, 10);
    if (Number.isNaN(idx) || idx < 1) {
      await ctx.reply("Укажите номер из /rss_list, например: /rss_del 1");
      return;
    }
    const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
    const feeds = parseRssFeedUrls(cfg?.rssFeedsJson);
    if (idx > feeds.length) {
      await ctx.reply("Нет такого номера.");
      return;
    }
    feeds.splice(idx - 1, 1);
    await prisma.contentConfig.update({ where: { id: 1 }, data: { rssFeedsJson: feeds } });
    await ctx.reply(`Удалено. Осталось лент: ${feeds.length}.`);
  });

  bot.command("rss_fetch", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ctx.reply("Запускаю обход лент новостей принудительно, без ожидания интервала планировщика…");
    await runContentSchedulerTick(getSchedulerDeps(), { skipInterval: true });
    await ctx.reply("Обход лент завершён. Проверьте целевой чат клуба и при необходимости журнал на сервере.");
  });

  bot.command("demo_seen_reset", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const r1 = await prisma.contentDemoSeenItem.deleteMany();
    const r2 = await prisma.rssSmmFilterSkip.deleteMany();
    await ctx.reply(
      `Сброшено: история демонстрационных показов — ${r1.count} записей; отброшенные материалы из соцсетей — ${r2.count}. Следующая команда /content_demo снова пройдётся по лентам с начала.`,
    );
  });

  bot.command("content_demo", async (ctx) => {
    await runContentDemo(ctx, env, prisma);
  });
}

/** Общая логика /content_demo — вынесена для использования из index. */
export async function runContentDemo(ctx: Context, env: EnvShape, prisma: PrismaClient): Promise<void> {
  if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;

  const targets = resolveBroadcastTargets(env);
  if (targets.length === 0) {
    await ctx.reply(
      "Сейчас бот в рабочем режиме на сервере, но целевой чат для публикации не настроен — проверьте MAIN_CHAT_ID и NODE_ENV в .env на сервере.",
    );
    return;
  }
  const targetHint = formatBroadcastTargetsHint(targets);

  await ctx.reply("Составляю текст поста…");

  const cfg = await prisma.contentConfig.findUnique({ where: { id: 1 } });
  const keys = buildAiKeys(env);
  const feeds = parseRssFeedUrls(cfg?.rssFeedsJson);

  if (feeds.length === 0) {
    await ctx.reply(
      "Лент новостей нет. Готовые выдуманные демонстрационные новости отключены — добавьте настоящие ленты командой /rss_add со списком адресов, при желании затем выполните /rss_fetch.",
    );
    return;
  }

  /** Освободить резерв RSS, если заменяем неопубликованный rss-черновик. */
  const prev = await loadModerationDraft(prisma);
  if (prev?.rssDedupeKey) {
    await prisma.rssDraftHold.delete({ where: { dedupeKey: prev.rssDedupeKey } }).catch(() => {});
  }

  const MAX_RSS_TRIES = 28;
  let chosen: { item: RssItemDraft; post: GeneratedPost } | null = null;
  for (let t = 0; t < MAX_RSS_TRIES; t++) {
    const item = await pickNextUnpostedItem(prisma, feeds, {
      ignorePostedHistory: true,
      skipContentDemoSeen: true,
    });
    if (!item) {
      break;
    }
    const post = await generateUniqueClubPost(prisma, keys, item.body, {
      promptAppend: cfg?.postPromptAppend,
    });
    if (post.source === "filter_skip") {
      await recordRssSmmFilterSkip(prisma, item.dedupeKey);
      console.log(`[content_demo] SMM filter skip: ${item.title.slice(0, 72)}`);
      continue;
    }
    chosen = { item, post };
    break;
  }

  if (!chosen) {
    await ctx.reply(
      "Сейчас среди доступных новостей нет подходящих афиш в формате «куда сходить», либо очередь лент пуста. Попробуйте позже, расширьте список командой /rss_list или выполните /demo_seen_reset (это сбрасывает в том числе отброшенные материалы).",
    );
    return;
  }

  const { item, post } = chosen;
  if (post.source === "filter_skip") {
    return;
  }

  const moderationOn = env.contentModerationTelegramUserId != null;
  if (moderationOn) {
    try {
      await prisma.rssDraftHold.create({ data: { dedupeKey: item.dedupeKey } });
    } catch (e) {
      console.warn("[content_demo] не удалось зарезервировать RSS:", e);
      await ctx.reply(
        "Не удалось зарезервировать новость из ленты (частая причина — уже есть незаконченный черновик). Проверьте /draft_status или сбросьте черновик через /post_discard, затем снова /content_demo.",
      );
      return;
    }
  }

  const rssFromFeed = {
    dedupeKey: item.dedupeKey,
    feedUrl: item.feedUrl,
    title: item.title,
    link: item.link,
  };

  await prisma.contentDemoSeenItem.upsert({
    where: { dedupeKey: item.dedupeKey },
    create: { dedupeKey: item.dedupeKey },
    update: { seenAt: new Date() },
  });

  const modId = env.contentModerationTelegramUserId;
  if (modId != null) {
    if (await hasPendingModerationDraft(prisma)) {
      await ctx.reply("Внимание: предыдущий черновик заменён новым.");
    }
    await saveModerationDraft(prisma, {
      bodyText: post.text,
      sourceKind: "rss",
      rssDedupeKey: rssFromFeed.dedupeKey,
      rssFeedUrl: rssFromFeed.feedUrl,
      rssTitle: rssFromFeed.title,
      rssLink: rssFromFeed.link,
    });
    try {
      await sendDraftToModeratorTelegram(ctx.telegram, modId, post.text);
    } catch (e) {
      console.error("[content_demo] sendDraftToModeratorTelegram:", e);
      await ctx.reply(
        "Черновик сохранён в базе данных, но не удалось отправить его модератору в Telegram. Проверьте в настройках номер модератора и то, что модератор хотя бы раз написал боту команду /start.",
      );
      return;
    }
    let cfgLine = "";
    if (cfg) {
      cfgLine = `\nНастройки: ${cfg.postsPerDay} постов за сутки; лент новостей: ${parseRssFeedUrls(cfg.rssFeedsJson).length}.`;
    }
    const srcHint = `\nМатериал: RSS. Заголовок: ${rssFromFeed.title.slice(0, 200)}${rssFromFeed.title.length > 200 ? "…" : ""}`;
    await ctx.reply(
      `Черновик отправлен модератору в личный чат (его номер в Telegram: ${modId}). Чтобы опубликовать в ${targetHint}, модератор пишет боту в личку фразу «в атаку».` +
        `\nОткуда взят текст: ${post.source === "llm" ? `нейросеть, провайдер ${post.provider}` : "временная заглушка без нейросети"}.` +
        srcHint +
        cfgLine,
    );
    return;
  }

  const body = post.text.length > 4000 ? `${post.text.slice(0, 3997)}…` : post.text;
  try {
    for (const t of targets) {
      await ctx.telegram.sendMessage(t.chatId, body, postThreadOptsForChat(String(t.chatId), env));
    }
  } catch (e) {
    console.error("[content_demo] sendMessage:", e);
    await ctx.reply("Не удалось отправить пост в чат. Посмотрите сообщения об ошибках на сервере.");
    return;
  }
  await rememberPublishedPostFingerprint(prisma, post.text);

  if (rssFromFeed) {
    await prisma.postedFeedItem.create({
      data: {
        dedupeKey: rssFromFeed.dedupeKey,
        feedUrl: rssFromFeed.feedUrl,
        title: rssFromFeed.title,
        link: rssFromFeed.link || null,
      },
    });
    await prisma.contentConfig.update({
      where: { id: 1 },
      data: { lastAutoPostAt: new Date() },
    });
  }

  let cfgLine = "";
  if (cfg) {
    cfgLine = `\nНастройки: ${cfg.postsPerDay} постов за сутки; лент новостей: ${parseRssFeedUrls(cfg.rssFeedsJson).length}.`;
  }

  const warn =
    env.nodeEnv === "production" && targets.some((t) => t.chatId === env.mainChatId)
      ? "\nСообщение ушло в основной чат клуба (в числе целевых)."
      : "";

  const srcLine = `\nОснова поста: новость из ленты «${rssFromFeed.title.slice(0, 80)}${rssFromFeed.title.length > 80 ? "…" : ""}».`;

  await ctx.reply(
    `Готово. Отправлено в: ${formatBroadcastTargetsHint(targets)}.\n` +
      `Откуда текст: ${post.source === "llm" ? `нейросеть, провайдер ${post.provider}` : "временная заглушка"}.` +
      srcLine +
      cfgLine +
      warn,
  );
}
