import { listenForFamilySubscriptions } from "./modules/broadcaster/familySubscription.js";
import { miniAppUrl } from "./modules/calendar/url.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Telegraf } from "telegraf";
import { createTelegramProxyAgent } from "./telegram/proxy.js";
import { pingAi } from "./aiPing.js";
import { formatBroadcastTargetsHint, resolveBroadcastTargets } from "./content/targetChat.js";
import { registerArticleDesk } from "./content/articleDesk.js";
import { startArticleAnnouncements } from "./content/articleAnnouncements.js";
import { startContentScheduler } from "./content/scheduler.js";
import {
  registerContentPanel,
  registerPostPromptCapture,
} from "./admin/contentPanel.js";
import {
  registerGameSettingsCommands,
  registerGameSettingsTextCapture,
} from "./admin/gameSettingsCommands.js";
import { registerModerationInbox } from "./admin/moderationInbox.js";
import { env } from "./env.js";
import { prisma } from "./db.js";
import { upsertAdministratorsFromChat, upsertUserFromTelegram } from "./userSync.js";
import { isTrackedChatAsync } from "./runtimeTracked.js";
import { rankTitleSyncChatIdRefs, registerDramAdjustCommand } from "./admin/dramAdjust.js";
import {
  bulkSyncRankTitlesInAllConfiguredChats,
  registerSyncMyRankTitleCommand,
  registerSyncRankTitlesCommand,
} from "./admin/syncRankTitles.js";
import {
  extractCommandName,
  isUserAdminOfChat,
  registerAdminCommandsPrivateOnlyMiddleware,
} from "./admin/privateAuth.js";
import { registerNewMemberWelcome } from "./onboarding/welcomeNewMembers.js";
import { registerBotAddedToChatWelcome } from "./onboarding/botAddedWelcome.js";
import { registerBotListenCommands } from "./admin/botListenCommands.js";
import { registerSayHiCommand } from "./admin/sayHiCommand.js";
import { registerMessageXpMiddleware } from "./gamification/messageXp.js";
import { registerRankBadgeOnMessageMiddleware } from "./gamification/rankBadgeOnMessage.js";
import { registerPendingRankTitleSyncMiddleware } from "./gamification/pendingRankTitleSync.js";
import { registerReplyThanksMiddleware } from "./gamification/replyThanks.js";
import { registerStatsCommand } from "./gamification/statsCommand.js";
import { registerTopCommand } from "./gamification/topCommand.js";
import { isMemberEligibleForRankTag, syncBotRankBadgeTitle, syncUserRankCustomTitle } from "./gamification/customTitleSync.js";
import { runRankBadgeStartupCleanupIfNeeded } from "./gamification/rankBadgeStartupCleanup.js";
import {
  ensureBotCanManageTags,
  ensureGroupMemberTagPermissions,
} from "./gamification/ensureMemberTagPermissions.js";
import { rankTierFromDrams } from "./gamification/ranks.js";
import {
  registerAwaitingAnnounceBriefCapture,
  registerPreflightPoster,
  setAnnounceBriefCaptureBlockers,
} from "./modules/preflightPoster/registerPreflightPoster.js";
import { registerTopicPlanner } from "./modules/preflightPoster/registerTopicPlanner.js";
import { registerMeetingQuestions } from "./modules/preflightPoster/registerMeetingQuestions.js";
import {
  registerAnnouncePromptSetup,
  isAwaitingAnnouncePromptReplace,
} from "./modules/preflightPoster/registerAnnouncePromptSetup.js";
import {
  registerAwaitingVocabThemeCapture,
  registerAwaitingVocabBgPromptCapture,
  registerVocabRenderer,
  isAwaitingVocabTextCapture,
} from "./modules/vocabRenderer/registerVocabRenderer.js";
import {
  registerMeetingReport,
  registerMeetingReportCapture,
  isAwaitingMeetingReportCapture,
} from "./modules/meetingReport/registerMeetingReport.js";
import { registerPrivateGuestGate } from "./modules/broadcaster/privateGuestGate.js";
import {
  registerBroadcasterModule,
  registerInviteDraftCapture,
  hasActiveInviteDraft,
} from "./modules/broadcaster/registerBroadcaster.js";
import { awaitingPostPromptInput } from "./admin/contentPanel.js";
import { registerTopicGames } from "./games/registerTopicGames.js";
import { normalizeLeadingBotCommandEntityMiddleware } from "./telegram/normalizeLeadingBotCommandEntity.js";
import { logWelcomeFileStatusAtStartup } from "./welcomeClubText.js";
import { registerHelpCommand } from "./help/registerHelpCommand.js";
import { registerCartelTapDispatcher } from "./help/cartelQuickMenu.js";
import { registerSayHiCartelCommands } from "./admin/sayHiCartelCommands.js";
import { requirePrivateCartelMember, resolveBotCreatorTelegramUserId } from "./admin/cartelAuth.js";
import { buildAiKeys } from "./llm/keys.js";
import { registerKnowledgeCommands } from "./knowledge/registerKnowledgeCommands.js";
import { ensureKnowledgeFiles } from "./knowledge/knowledgeMemory.js";
import {
  registerForumContextSendMessageThreadFix,
  registerForumReplyInSameTopicMiddleware,
  registerForumTopicCommandGateMiddleware,
} from "./telegram/forumTopicMiddleware.js";
import { registerPrivateChatFlatModeMiddleware } from "./telegram/privateChatFlatMode.js";
import {
  updateBotTopicsFlags,
} from "./telegram/botTopicsMode.js";
import {
  forumTopicGateShouldApply,
  loadForumTopicCommandsRelMtime,
  resolveForumTopicCommandsPath,
} from "./telegram/forumTopicCommandsConfig.js";
import { registerForumGateTapHandler, isForumTopicCommandGateEnabled } from "./telegram/forumGateToggle.js";
import { registerCreatorConversation } from "./organizer/creatorConversation.js";
import { registerGrowthAttendance } from "./modules/growth/attendance.js";
import { startGrowthDelivery } from "./modules/growth/feed.js";
import { registerSchedule } from "./modules/schedule/registerSchedule.js";

const telegramProxyAgent = createTelegramProxyAgent(env.telegramProxyUrl);
const bot = new Telegraf(env.botToken, {
  telegram: telegramProxyAgent ? { agent: telegramProxyAgent } : {},
});
const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
/** Личка: один поток сообщений без веток (Telegram «режим тем» у бота). */
registerPrivateChatFlatModeMiddleware(bot);
/** До остальных middleware: ответы ctx.reply в ту же тему форума (обход бага Telegraf getThreadId / is_topic_message). */
registerForumContextSendMessageThreadFix(bot);
logWelcomeFileStatusAtStartup();
void ensureKnowledgeFiles().catch((err) => {
  console.error("ensureKnowledgeFiles:", err);
});
if (resolveBotCreatorTelegramUserId(env) == null) {
  console.warn(
    "[cartel] Не задан BOT_CREATOR_TELEGRAM_USER_ID и CONTENT_MODERATION_TELEGRAM_USER_ID — команду /cartel_set некому выполнить; /help сработает только для id из списка Картеля (после того как список удастся задать вручную в БД).",
  );
}

/** Переключатель строгого режима тем — до общего tap_*, иначе tap_forum_gate попадёт в симуляцию команды. */
registerForumGateTapHandler(bot, prisma, env);
/** Личка для не-Картеля: только /start, «Вступить в семью» и опросы — до tap_* и команд. */
const articleDesk = registerArticleDesk(bot, env, buildAiKeys(env));
registerGrowthAttendance(bot, prisma, env, buildAiKeys(env));
registerPrivateGuestGate(bot, prisma, env);
/** Расписание: личный ввод Картеля и голосовые — до остальных режимов захвата. */
registerSchedule(bot, prisma, env, buildAiKeys(env));
/** Инлайн-кнопки tap_* — регистрируем рано, чтобы callback доходил до обработчика и всегда получал answerCbQuery (иначе у кнопки «крутится» загрузка). */
registerCartelTapDispatcher(bot, prisma, env, buildAiKeys(env));
/** Модуль 3: /start, семья, приглашения, poll_answer — до остальных команд. */
registerBroadcasterModule(bot, prisma, env);

/**
 * В группах /start не обрабатываем (только тихо отбрасываем).
 */
bot.use(async (ctx, next) => {
  const msg = ctx.message;
  if (!msg || !("text" in msg) || typeof msg.text !== "string") return next();
  const name = extractCommandName(msg.text);
  if (name !== "start") return next();
  const chat = ctx.chat;
  if (chat && chat.type !== "private") {
    return;
  }
  return next();
});

/**
 * Часть 5 плана: в группах отвечаем с учётом режима прослушивания (/bot_listen).
 */
/** В группе «не в списке прослушивания» всё равно обрабатываем — иначе бот молчит, хотя команды для участников. */
const COMMANDS_PASSTHROUGH_WHEN_CHAT_NOT_LISTENED = new Set([
  "help",
  "commands",
  "stats",
  "top",
]);

const GAME_LS_COMMAND_HINTS = new Set([
  "game100_start",
  "game100_help",
  "game100_stop",
  "game100_hint",
  "game100_next",
  "gamehang_start",
  "gamehang_help",
  "gamehang_stop",
  "gamehang_hint",
  "jan_start",
  "jan_help",
  "game_settings",
  "game_prompt",
  "game_prompt_begin",
  "game_prompt_clear",
  "game_behavior",
  "game_behavior_begin",
  "game_behavior_clear",
  "game_difficulty",
  "game_chat",
]);

/** Explicit creator mentions/replies also work in groups outside the club allowlist. */
registerCreatorConversation(bot, env, buildAiKeys(env), "group");

bot.use(async (ctx, next) => {
  const chat = ctx.chat;
  if (chat == null) {
    return next();
  }
  if (chat.type !== "private" && !(await isTrackedChatAsync(chat.id, env, prisma))) {
    const msg = ctx.message;
    if (msg && "text" in msg && typeof msg.text === "string") {
      const name = extractCommandName(msg.text);
      if (name && COMMANDS_PASSTHROUGH_WHEN_CHAT_NOT_LISTENED.has(name)) {
        return next();
      }
      if (name && GAME_LS_COMMAND_HINTS.has(name)) {
        await ctx
          .reply(
            "Бот не обслуживает этот чат (он не отмечен как тестовый или основной чат клуба в настройках), либо вы написали команду запуска игры в группе.\n\n" +
              "Команды /game100_start, /gamehang_start, /jan_start работают только в личном переписывании с ботом. Откройте бота в личку и отправьте команду там.",
          )
          .catch(() => {});
      }
    }
    return;
  }
  return next();
});

/** Форум-супергруппа: ответы в ту же тему; опционально — только разрешённые команды из forum-topic-commands.txt */
registerForumReplyInSameTopicMiddleware(bot);
registerForumTopicCommandGateMiddleware(bot, env, prisma);

registerAdminCommandsPrivateOnlyMiddleware(bot);
/** Текст брифа для анонса — до normalizeLeadingBotCommand (иначе «23/9» ломается как «/9»). */
registerAwaitingAnnounceBriefCapture(bot, prisma, env, buildAiKeys(env));
setAnnounceBriefCaptureBlockers({
  announcePrompt: (uid) => isAwaitingAnnouncePromptReplace(uid),
  inviteDraft: hasActiveInviteDraft,
  vocabText: isAwaitingVocabTextCapture,
  postPrompt: (uid) => awaitingPostPromptInput.has(uid),
  meetingReport: isAwaitingMeetingReportCapture,
});
/**
 * Обязательно до всех bot.command: Telegraf сопоставляет команду только если entities[0] — bot_command с offset 0.
 * В личке Telegram нередко ставит в начало другие сущности (ссылка, кастомный эмодзи и т.д.) — тогда команды «молчат».
 */
normalizeLeadingBotCommandEntityMiddleware(bot);
registerHelpCommand(bot, prisma, env);
registerSayHiCartelCommands(bot, prisma, env);

/** Любое событие в отслеживаемых чатах: сохраняем отправителя и вошедших по инвайту. */
bot.use(async (ctx, next) => {
  try {
    const chatId = ctx.chat?.id;
    if (!(await isTrackedChatAsync(chatId, env, prisma))) {
      return next();
    }
    if (ctx.from && !ctx.from.is_bot) {
      await upsertUserFromTelegram(prisma, ctx.from);
    }
    const msg = ctx.message;
    if (msg && "new_chat_members" in msg && Array.isArray(msg.new_chat_members)) {
      for (const u of msg.new_chat_members) {
        if (!u.is_bot) await upsertUserFromTelegram(prisma, u);
      }
    }
  } catch (e) {
    console.error("userSync middleware:", e);
  }
  return next();
});

registerPendingRankTitleSyncMiddleware(bot, prisma, env);
registerRankBadgeOnMessageMiddleware(bot, prisma, env);
/** Фото и текст черновика «Пригласить на встречу». */
registerInviteDraftCapture(bot, prisma, env);
/** Фото/видео и ручной текст отчёта о встрече. */
registerMeetingReportCapture(bot, prisma, env, buildAiKeys(env));
/** Название темы для /draft_vocab — аналогично, до игр и XP. */
registerAwaitingVocabThemeCapture(bot, prisma, env, buildAiKeys(env));
/** Базовый промт фона модуля 2 после /vocab_bg_prompt_begin. */
registerAwaitingVocabBgPromptCapture(bot, prisma, env);
/** Чат-игры в Topic: обрабатывают текст раньше начисления драм за сообщения. */
registerTopicGames(bot, prisma, env, buildAiKeys(env));
registerMessageXpMiddleware(bot, prisma, env);
registerReplyThanksMiddleware(bot, prisma, env);

registerNewMemberWelcome(bot, prisma, env);
registerBotAddedToChatWelcome(bot, prisma, env);

registerStatsCommand(bot, prisma, env);
registerTopCommand(bot, prisma, env);
registerPreflightPoster(bot, prisma, env, buildAiKeys(env));
registerTopicPlanner(bot, prisma, env);
registerMeetingQuestions(bot, env);
registerAnnouncePromptSetup(bot, prisma, env);
registerVocabRenderer(bot, prisma, env, buildAiKeys(env));
registerMeetingReport(bot, prisma, env, buildAiKeys(env));
registerKnowledgeCommands(bot, prisma, env);

registerPostPromptCapture(bot, prisma, env);
registerGameSettingsTextCapture(bot, prisma, env);
registerGameSettingsCommands(bot, prisma, env);

registerModerationInbox(bot, prisma, env, buildAiKeys(env));

registerBotListenCommands(bot, prisma, env);
registerDramAdjustCommand(bot, prisma, env);
registerSyncRankTitlesCommand(bot, prisma, env);
registerSyncMyRankTitleCommand(bot, prisma, env);
/** Изменение статуса участника (в т.ч. вступление), только если бот — админ чата. */
bot.on("chat_member", async (ctx) => {
  try {
    const upd = ctx.chatMember;
    if (!upd) return;
    const chatId = upd.chat.id;
    if (!(await isTrackedChatAsync(chatId, env, prisma))) return;
    const user = upd.new_chat_member.user;
    if (user.is_bot) return;
    await upsertUserFromTelegram(prisma, user);

    const wasEligible = isMemberEligibleForRankTag(upd.old_chat_member);
    const nowEligible = isMemberEligibleForRankTag(upd.new_chat_member);
    if (!wasEligible && nowEligible) {
      const sync = await syncUserRankCustomTitle(
        bot.telegram,
        prisma,
        env,
        chatId,
        upd.chat.type,
        user.id,
      );
      if (!sync.ok) {
        console.error("chat_member rank title on join:", chatId, user.id, sync.error);
      }
    }
  } catch (e) {
    console.error("chat_member:", e);
  }
});

registerSayHiCommand(bot, prisma, env);

/** В личке: админ клуба — обновить администраторов в БД для групп, где у вас есть права. */
bot.command("sync_admins", async (ctx) => {
  if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
  const uid = ctx.from!.id;
  const lines: string[] = [];
  if (await isUserAdminOfChat(ctx.telegram, env.testChatId, uid)) {
    const n = await upsertAdministratorsFromChat(prisma, ctx.telegram, env.testChatId);
    lines.push(`Тестовая группа клуба: в базе данных ${n} администраторов.`);
  }
  if (env.mainChatId && (await isUserAdminOfChat(ctx.telegram, env.mainChatId, uid))) {
    const n = await upsertAdministratorsFromChat(prisma, ctx.telegram, env.mainChatId);
    lines.push(`Основная группа клуба: в базе данных ${n} администраторов.`);
  }
  if (lines.length === 0) {
    await ctx.reply("Не удалось подтвердить права администратора через Telegram.");
    return;
  }
    await ctx.reply(
      `${lines.join("\n")}\n\nОстальные участники появятся в базе, когда напишут в отслеживаемый чат или войдут в группу после того, как бота сделали администратором.`,
    );
});

/** В личке: проверка PostgreSQL. */
bot.command("dbcheck", async (ctx) => {
  if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
  await prisma.$queryRaw`SELECT 1`;
  const n = await prisma.user.count();
  await ctx.reply(
    `База данных: соединение в порядке. Записей о пользователях: ${n}.\n\n` +
      "Это люди, о которых бот уже узнал из Telegram (сообщения, вступления, список администраторов). Полного списка всех участников группы у интерфейса Telegram для ботов нет.",
  );
});

/** В личке: проверка ответа нейросети по ключу из настроек. */
bot.command("aicheck", async (ctx) => {
  if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
  const r = await pingAi(buildAiKeys(env));
  if (r.ok) {
    await ctx.reply(`Нейросеть отвечает нормально (провайдер ${r.provider}). Фрагмент ответа: «${r.sample}».`);
  } else {
    await ctx.reply(`Нейросеть недоступна или ошибка (провайдер ${r.provider}): ${r.error}`);
  }
});

registerContentPanel(bot, prisma, env, () => ({
  prisma,
  telegram: bot.telegram,
  env,
  aiKeys: buildAiKeys(env),
}));

/** Lowest-priority private conversation: existing commands and admin captures run first. */
registerCreatorConversation(bot, env, buildAiKeys(env), "private");

let articleDeskTimer: NodeJS.Timeout | undefined;
let articleAnnouncementTimer: NodeJS.Timeout | undefined;
let contentSchedulerTimer: NodeJS.Timeout | undefined;

bot.catch((err, ctx) => {
  console.error("Ошибка в обработчике:", err);
  if (ctx.chat) {
    void ctx.reply("Произошла ошибка. Попробуйте позже.").catch(() => {});
  }
});

async function main() {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
  startGrowthDelivery(prisma);
  console.log("PostgreSQL: подключение установлено");

  const usersForLevel = await prisma.user.findMany({ select: { id: true, xp: true, level: true } });
  for (const row of usersForLevel) {
    const t = rankTierFromDrams(row.xp);
    if (row.level !== t) {
      await prisma.user.update({ where: { id: row.id }, data: { level: t } });
    }
  }
  if (usersForLevel.length) {
    console.log("Уровни (ранги 1–30) сверены с драмами для всех пользователей в БД");
  }

  const routes = resolveBroadcastTargets(env);
  console.log(
    routes.length > 0
      ? `Маршрут контента: ${formatBroadcastTargetsHint(routes)}; BROADCAST_CHAT_MODE=${env.broadcastChatMode}, NODE_ENV=${env.nodeEnv}`
      : `Маршрут контента: отключён (проверьте MAIN_CHAT_ID и BROADCAST_CHAT_MODE=${env.broadcastChatMode}, NODE_ENV=${env.nodeEnv})`,
  );

  const rankTitleRefs = rankTitleSyncChatIdRefs(env);
  console.log(
    `[rank-title-sync] целевые чаты для подписей звания (ID): ${rankTitleRefs.length ? rankTitleRefs.join(", ") : "— ни одного —"}`,
  );

  try {
    const forumCfgPath = resolveForumTopicCommandsPath(botRootDir, env.forumTopicCommandsFile);
    const { cfg } = loadForumTopicCommandsRelMtime(forumCfgPath);
    const strictOn = await isForumTopicCommandGateEnabled(prisma);
    const fileOk = Boolean(cfg && forumTopicGateShouldApply(cfg));
    if (strictOn && fileOk) {
      console.log(
        `[forum-topic] строгий режим ВКЛ: команды только в темах из файла (${forumCfgPath}).`,
      );
    } else {
      console.log(
        `[forum-topic] строгий режим ВЫКЛ (БД): ответы в форум-группе — в ту же тему; команды из любой темы разрешены. Включить: кнопка под /help или обновить поле в БД. FORUM_TOPIC_COMMAND_GATE в .env — только начальное значение при первом seed.`,
      );
    }
  } catch (e) {
    console.warn("[forum-topic] не удалось прочитать конфиг тем:", e);
  }

  const calendarUrl = miniAppUrl();
  if (calendarUrl && process.env.VERNATUN_FAMILY_SOCKET_ENABLED === "1") {
    await listenForFamilySubscriptions(env.botToken).catch(() => console.error("[family] Subscription socket unavailable"));
  }
  if (calendarUrl) await bot.telegram.setChatMenuButton({ menuButton: { type: "web_app", text: "Расписание и запись", web_app: { url: calendarUrl } } }).catch(() => console.warn("Не удалось обновить кнопку меню афиши."));
  await bot.telegram.deleteWebhook({ drop_pending_updates: false }).catch((e) => {
    console.warn("deleteWebhook before launch:", e);
  });
  await bot.launch({ allowedUpdates: ["message", "edited_message", "callback_query", "chat_member", "my_chat_member", "poll_answer"] }, () => {
    console.log(`Бот запущен (NODE_ENV=${env.nodeEnv})`);
    void (async () => {
      try {
        for (const chatRef of rankTitleRefs) {
          const n = await upsertAdministratorsFromChat(prisma, bot.telegram, chatRef);
          console.log(`Синхронизация админов чата ${chatRef}: ${n} записей`);
        }
      } catch (e) {
        console.error("Синхронизация админов при старте:", e);
      }
      let botUserId: number | null = null;
      try {
        const me = await bot.telegram.getMe();
        botUserId = me.id;
        const meTopics = me as typeof me & {
          has_topics_enabled?: boolean;
          allows_users_to_create_topics?: boolean;
        };
        updateBotTopicsFlags(meTopics);
        if (meTopics.has_topics_enabled) {
          console.warn(
            "[topics] В @BotFather включён Threaded Mode — Telegram создаёт темы в личке. Отключите: Bot Settings → Threads.",
          );
        }
        await syncBotRankBadgeTitle(bot.telegram, env, me.id, rankTitleSyncChatIdRefs(env));
        await ensureGroupMemberTagPermissions(bot.telegram, env);
        await ensureBotCanManageTags(bot.telegram, env, me.id);
      } catch (e) {
        console.error("Подпись бота «Картель»:", e);
      }
      try {
        if (botUserId != null) {
          const cleanup = await runRankBadgeStartupCleanupIfNeeded(
            bot.telegram,
            prisma,
            env,
            botUserId,
          );
          if (!cleanup.skipped) {
            console.log(
              `[rank-badge-cleanup] итог: чатов ${cleanup.chats}, снято админок ${cleanup.demoted}, плашек ${cleanup.tagsSet}, ошибок ${cleanup.tagErrors}`,
            );
          }
        }
      } catch (e) {
        console.error("Одноразовая очистка админок под звания:", e);
      }
      articleDeskTimer = articleDesk.start();
      const articleChannel = process.env.VERNATUN_ARTICLE_CHANNEL?.trim();
      if (articleChannel) articleAnnouncementTimer = startArticleAnnouncements(prisma, bot.telegram, articleChannel);
      contentSchedulerTimer = startContentScheduler({
        prisma,
        telegram: bot.telegram,
        env,
        aiKeys: buildAiKeys(env),
      });
      console.log("Планировщик контента (RSS): тик каждые 15 минут");

      if (env.syncRankTitlesAfterStart) {
        try {
          const r = await bulkSyncRankTitlesInAllConfiguredChats(bot.telegram, prisma, env);
          console.log(
            `SYNC_RANK_TITLES_AFTER_START: в прогоне ${r.users} польз. (в базе до: ${r.fromDb}, новых из админов чатов: ${r.fromAdmins}), подписей выставлено ${r.set}, пропусков ${r.skip}, ошибок ${r.err}. Удалите SYNC_RANK_TITLES_AFTER_START из .env после прогона.`,
          );
        } catch (e) {
          console.error("SYNC_RANK_TITLES_AFTER_START:", e);
        }
      }
    })();
  });
}

void main().catch((e) => {
  console.error("main():", e);
  // Важно: при 409 Conflict polling уже мёртв, а таймеры (scheduler) держат
  // event loop — без exit процесс «жив», но кнопки/сообщения больше не приходят.
  process.exit(1);
});

async function shutdown(signal: string) {
  if (articleDeskTimer) clearInterval(articleDeskTimer);
  if (articleAnnouncementTimer) clearInterval(articleAnnouncementTimer);
  if (contentSchedulerTimer) clearInterval(contentSchedulerTimer);
  bot.stop(signal);
  await prisma.$disconnect();
  process.exit(0);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

