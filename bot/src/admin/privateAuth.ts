import type { Context, Telegraf } from "telegraf";
import type { Telegram } from "telegraf";
import type { EnvShape } from "../env.js";

/** Команды настройки и диагностики — только в личке (в группах перехватываются middleware). */
export const ADMIN_COMMANDS_PRIVATE_ONLY = new Set([
  "dbcheck",
  "aicheck",
  "sync_admins",
  "content_panel",
  "content_demo",
  "demo_seen_reset",
  "post_prompt",
  "post_prompt_begin",
  "post_prompt_clear",
  "posts_per_day",
  "rss_list",
  "rss_add",
  "rss_del",
  "rss_fetch",
  "post_revise_begin",
  "post_discard",
  "draft_status",
  "knowledge_base",
  "draft_post",
  "announce_prompt",
  "draft_vocab",
  "vocab_topics",
  "vocab_reindex",
  "vocab_bg_prompt",
  "vocab_bg_prompt_begin",
  "vocab_bg_prompt_reset",
  "vocab_intro_prompt",
  "vocab_intro_prompt_begin",
  "vocab_intro_prompt_reset",
  "vocab_intro_set",
  "adjust_drams",
  "add_points",
  "sync_rank_titles",
  "sync_my_rank_title",
  "bot_listen",
  "say_hi",
  "sayhi",
  "say_hi_setup",
  "say_hi_config",
  "say_hi_setup_cancel",
  "cartel_set",
  "cartel_add",
  "new_member_welcome_setup",
  "new_member_welcome_setup_cancel",
]);

export function extractCommandName(text: string): string | null {
  const t = text.trim();
  if (!t.startsWith("/")) return null;
  const part = t.slice(1).split(/\s+/)[0] ?? "";
  const name = part.split("@")[0]?.toLowerCase() ?? "";
  return name || null;
}

/**
 * В группе на команду из списка — короткий ответ, дальше стек не идёт.
 * В личке — пропускаем дальше.
 */
export function registerAdminCommandsPrivateOnlyMiddleware(bot: Telegraf): void {
  bot.use(async (ctx, next) => {
    const msg = ctx.message;
    if (!msg || !("text" in msg)) return next();
    const chat = ctx.chat;
    if (!chat || chat.type === "private") return next();

    const name = extractCommandName(msg.text);
    if (!name || !ADMIN_COMMANDS_PRIVATE_ONLY.has(name)) return next();

    await ctx.reply(
      "Настройки, подсказки для нейросети, ленты новостей и проверки работают только в личном переписывании с ботом. Откройте бота в личку и отправьте команду там. В группе по-прежнему остаются обычные посты и опросы.",
    );
    return;
  });
}

export async function isUserAdminOfChat(
  telegram: Telegram,
  chatIdStr: string,
  userId: number,
): Promise<boolean> {
  try {
    const m = await telegram.getChatMember(chatIdStr, userId);
    return m.status === "creator" || m.status === "administrator";
  } catch {
    return false;
  }
}

export async function isClubGroupAdmin(
  telegram: Telegram,
  env: EnvShape,
  userId: number,
): Promise<boolean> {
  if (await isUserAdminOfChat(telegram, env.testChatId, userId)) return true;
  if (env.mainChatId) {
    return isUserAdminOfChat(telegram, env.mainChatId, userId);
  }
  return false;
}

/** Личка + админ тестовой или основной группы клуба. */
export async function requirePrivateClubAdmin(ctx: Context, env: EnvShape): Promise<boolean> {
  if (ctx.chat?.type !== "private") {
    await ctx.reply(
      "Эта команда работает только в личном переписывании с ботом. В групповом чате бот публикует только заранее согласованный контент.",
    );
    return false;
  }
  const uid = ctx.from?.id;
  if (uid == null) return false;

  const ok = await isClubGroupAdmin(ctx.telegram, env, uid);
  if (!ok) {
    await ctx.reply(
      "Нужны права администратора в тестовой группе клуба (она указана в настройках бота на сервере). " +
        "Если в настройках задан основной чат клуба — достаточно быть администратором именно этой основной группы.",
    );
    return false;
  }
  return true;
}
