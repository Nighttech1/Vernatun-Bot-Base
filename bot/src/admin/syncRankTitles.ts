import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { syncBotRankBadgeTitle } from "../gamification/customTitleSync.js";
import { upsertAdministratorsFromChat, upsertUserFromTelegram } from "../userSync.js";
import { rankTitleSyncChatIdRefs, syncRankTitleInTrackedChats } from "./dramAdjust.js";
import { requirePrivateCartelMember } from "./cartelAuth.js";

const DELAY_MS_BETWEEN_USERS = 120;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type BulkSyncRankTitlesResult = {
  users: number;
  fromDb: number;
  fromAdmins: number;
  set: number;
  skip: number;
  err: number;
};

/**
 * Все tg id, для кого имеет смысл выставить звание: записи в БД + все админы из чатов званий
 * (их сначала кладём в БД через upsertAdministratorsFromChat).
 */
/**
 * Участники основного чата, которые уже есть в БД бота: проверка через getChatMember (полного списка у API нет).
 * Не зависит от режима прослушивания чатов (/bot_listen) для входящих сообщений — это вызовы API Telegram.
 */
export async function collectMainChatMemberTgIdsFromDatabase(
  telegram: Telegraf["telegram"],
  prisma: PrismaClient,
  mainChatIdStr: string,
  delayMs: number,
): Promise<number[]> {
  const rows = await prisma.user.findMany({ select: { tgId: true } });
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const uid = Number(rows[i]!.tgId);
    if (!Number.isFinite(uid) || uid <= 0) continue;
    try {
      const m = await telegram.getChatMember(mainChatIdStr, uid);
      const ok =
        m.status === "member" ||
        m.status === "administrator" ||
        m.status === "creator" ||
        (m.status === "restricted" && "is_member" in m && m.is_member === true);
      if (ok) out.push(uid);
    } catch {
      /* не в чате */
    }
    if (delayMs > 0 && i + 1 < rows.length) await delay(delayMs);
  }
  return [...new Set(out)];
}

export async function collectTgIdsForRankTitleSync(
  telegram: Telegraf["telegram"],
  prisma: PrismaClient,
  env: EnvShape,
): Promise<{ ids: number[]; fromDb: number; newProfilesFromAdminChats: number; mainChatMembersResolved: number }> {
  const rowsBefore = await prisma.user.findMany({ select: { tgId: true } });
  const dbBefore = new Set(rowsBefore.map((r) => Number(r.tgId)));

  const adminTgIds = new Set<number>();
  const refs = rankTitleSyncChatIdRefs(env);
  for (const idStr of refs) {
    try {
      await upsertAdministratorsFromChat(prisma, telegram, idStr);
      const admins = await telegram.getChatAdministrators(idStr);
      for (const m of admins) {
        if (!m.user.is_bot) adminTgIds.add(m.user.id);
      }
    } catch (e) {
      console.error("collectTgIdsForRankTitleSync:", idStr, e);
    }
  }

  let newProfilesFromAdminChats = 0;
  for (const id of adminTgIds) {
    if (!dbBefore.has(id)) newProfilesFromAdminChats++;
  }

  const rowsAfter = await prisma.user.findMany({ select: { tgId: true } });
  const ids = new Set<number>([...adminTgIds, ...rowsAfter.map((r) => Number(r.tgId))]);

  let mainChatMembersResolved = 0;
  if (env.mainChatId) {
    const mainMembers = await collectMainChatMemberTgIdsFromDatabase(
      telegram,
      prisma,
      env.mainChatId,
      DELAY_MS_BETWEEN_USERS,
    );
    mainChatMembersResolved = mainMembers.length;
    for (const id of mainMembers) ids.add(id);
  }

  return {
    ids: [...ids],
    fromDb: rowsBefore.length,
    newProfilesFromAdminChats,
    mainChatMembersResolved,
  };
}

/** Массовая синхронизация подписей звания во всех настроенных чатах (как /sync_rank_titles). */
export async function bulkSyncRankTitlesInAllConfiguredChats(
  telegram: Telegraf["telegram"],
  prisma: PrismaClient,
  env: EnvShape,
): Promise<BulkSyncRankTitlesResult> {
  const { ids, fromDb, newProfilesFromAdminChats } = await collectTgIdsForRankTitleSync(telegram, prisma, env);

  let setCount = 0;
  let skipCount = 0;
  let errCount = 0;
  for (let i = 0; i < ids.length; i++) {
    const tid = ids[i]!;
    const lines = await syncRankTitleInTrackedChats(telegram, prisma, env, tid);
    for (const line of lines) {
      if (line.includes("ошибка")) errCount++;
      else if (line.includes("плашка звания выставлена")) setCount++;
      else skipCount++;
    }
    if (i + 1 < ids.length) await delay(DELAY_MS_BETWEEN_USERS);
  }
  const me = await telegram.getMe();
  await syncBotRankBadgeTitle(telegram, env, me.id, rankTitleSyncChatIdRefs(env));

  return {
    users: ids.length,
    fromDb,
    fromAdmins: newProfilesFromAdminChats,
    set: setCount,
    skip: skipCount,
    err: errCount,
  };
}

/**
 * Личка, админ клуба: для каждого пользователя в БД пробуем выставить подпись звания
 * в TEST, MAIN и чатах из RANK_TITLE_SYNC_CHAT_IDS (кто в чате — получит; иначе пропуск в отчёте).
 */
export function registerSyncRankTitlesCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("sync_rank_titles", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env, { silentIfNotPrivate: true }))) return;

    const refs = rankTitleSyncChatIdRefs(env);
    const refsLine = refs.length
      ? refs.join(", ")
      : "— сейчас ни одного чата не настроено (проверьте тестовый чат в файле настроек на сервере) —";
    const extraHint =
      env.rankTitleSyncExtraChatIds.length > 0
        ? ` Дополнительные чаты для подписей званий: ${env.rankTitleSyncExtraChatIds.join(", ")}.`
        : " Если подпись звания нужна ещё в отдельной группе — попросите администратора добавить номер этой группы в настройки (отдельный список дополнительных чатов для званий).";

    await ctx.reply(
      "В каких чатах бот выставляет подпись звания (номера чатов): " +
        refsLine +
        "\n\nЕсли нужной группы нет в этом списке, бот там подпись не трогает — останется то, что было (вручную или от старых настроек).\n\n" +
        "Что сейчас произойдёт: заносим в базу администраторов из этих чатов; для основного чата дополнительно проверяем всех, кто уже есть в базе бота и реально состоит в основной группе — им бот выставляет нативную плашку звания (setChatMemberTag) по драмам в базе. " +
        "В группу бот ничего не пишет — только вызовы Telegram для плашек." +
        "\n\nТекст подписи не длиннее шестнадцати символов." +
        extraHint +
        " Подождите: при большой базе это может занять несколько минут.",
    );

    const { ids, fromDb, newProfilesFromAdminChats, mainChatMembersResolved } =
      await collectTgIdsForRankTitleSync(bot.telegram, prisma, env);
    let setCount = 0;
    let skipCount = 0;
    let errCount = 0;

    for (let i = 0; i < ids.length; i++) {
      const tid = ids[i]!;
      const lines = await syncRankTitleInTrackedChats(bot.telegram, prisma, env, tid);
      for (const line of lines) {
        if (line.includes("ошибка")) errCount++;
        else if (line.includes("плашка звания выставлена")) setCount++;
        else skipCount++;
      }
      if (i + 1 < ids.length) await delay(DELAY_MS_BETWEEN_USERS);
    }

    await ctx.reply(
      `Готово.\n` +
        `Уникальных пользователей в этом прогоне: ${ids.length} (записей в базе до начала: ${fromDb}; новых профилей из списка администраторов чатов: ${newProfilesFromAdminChats}` +
        (env.mainChatId
          ? `; участников основного чата найдено по базе: ${mainChatMembersResolved}`
          : "") +
        `).\n` +
        `• плашка звания выставлена (суммарно по чатам): ${setCount}\n` +
        `• пропуск или уже было нормально (человека нет в чате, это владелец, функция отключена и подобное): ${skipCount}\n` +
        `• ошибки со стороны Telegram: ${errCount}\n\n` +
        `В основном чате бот обходит записи в базе и проверяет членство через Telegram; полного списка всех подписчиков у Bot API нет — в прогон попадают те, кто уже в базе (писал в отслеживаемом чате, вступил при видимости бота и т.д.). ` +
        `Команду /sync_rank_titles нужно отправлять в личном чате с ботом. ` +
        `Если много ошибок — частая причина: у бота нет права «управлять тегами участников» (can_manage_tags).\n\n` +
        `Текст подписи берётся из таблицы званий по драмам в базе. Изменить пороги и названия — в коде (ranks.ts) и файле Zvania. Правка драм только создателем: /adjust_drams.`,
    );

    const me = await bot.telegram.getMe();
    await syncBotRankBadgeTitle(bot.telegram, env, me.id, rankTitleSyncChatIdRefs(env));
  });
}

/**
 * Личка, админ клуба: только для отправителя — выставить подпись звания в TEST/MAIN/RANK_TITLE_SYNC по драмам из базы.
 * Удобно, если админка уже есть и нужно обновить только текст звания.
 */
export function registerSyncMyRankTitleCommand(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("sync_my_rank_title", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env, { silentIfNotPrivate: true }))) return;
    const from = ctx.from;
    if (!from) return;
    await upsertUserFromTelegram(prisma, from);
    const lines = await syncRankTitleInTrackedChats(bot.telegram, prisma, env, from.id);
    const me = await bot.telegram.getMe();
    await syncBotRankBadgeTitle(bot.telegram, env, me.id, rankTitleSyncChatIdRefs(env));
    await ctx.reply(
      `Ваш номер в Telegram: ${from.id}\n` +
        `Результат по чатам:\n${lines.length ? lines.map((l) => `• ${l}`).join("\n") : "— нет настроенных чатов для званий —"}\n\n` +
        `Если написано, что плашка выставлена — текст в группе должен совпасть с драмами в базе. ` +
        `Если пропуск — вы не состоите в этом чате, вы администратор чата, либо Telegram не даёт сменить плашку (часто так бывает у владельца группы). ` +
        `Служебная группа должна быть указана в настройках как основной или тестовый чат, либо в списке дополнительных чатов для званий.`,
    );
  });
}
