import type { EnvShape } from "../../env.js";
import type { BotListenMode } from "../../runtimeTracked.js";
import { resolveBroadcastTargets, type BroadcastTarget } from "../../content/targetChat.js";

export type PublishDestination = {
  chats: BroadcastTarget[];
  channelId: string | null;
};

function uniqPushChats(out: BroadcastTarget[], t: BroadcastTarget): void {
  if (out.some((x) => x.chatId === t.chatId)) return;
  out.push(t);
}

/**
 * Куда публиковать **анонсы встреч** (префлайт /draft_post, /lesson_announce_send, слоты).
 *
 * - **both** (по умолчанию): основной чат + канал (TELEGRAM_CHANNEL_ID), без тестового.
 * - **all**: тестовый + основной + канал.
 * - **test_only** / **main_only**: только выбранный чат + канал.
 */
export function resolveAnnouncePublishDestinations(
  env: EnvShape,
  listenMode: BotListenMode,
): PublishDestination {
  const channelId = env.telegramChannelId?.trim() || null;
  const chats: BroadcastTarget[] = [];

  if (listenMode === "all") {
    uniqPushChats(chats, { chatId: env.testChatId, label: "тестовый чат (bot_listen all)" });
    if (env.mainChatId) {
      uniqPushChats(chats, { chatId: env.mainChatId, label: "основной чат (bot_listen all)" });
    }
  } else if (listenMode === "test_only") {
    uniqPushChats(chats, { chatId: env.testChatId, label: "тестовый чат (bot_listen test)" });
  } else if (listenMode === "main_only") {
    if (env.mainChatId) {
      uniqPushChats(chats, { chatId: env.mainChatId, label: "основной чат (bot_listen main)" });
    }
  } else {
    if (env.mainChatId) {
      uniqPushChats(chats, { chatId: env.mainChatId, label: "основной чат (анонсы)" });
    } else {
      for (const t of resolveBroadcastTargets(env)) {
        uniqPushChats(chats, t);
      }
    }
  }

  return { chats, channelId };
}

/** Куда публиковать карточки слов и прочий контент по BROADCAST (без режима bot_listen all). */
export function resolvePublishDestinations(env: EnvShape): PublishDestination {
  const chats = resolveBroadcastTargets(env);
  const channelId = env.telegramChannelId?.trim() || null;
  return { chats, channelId };
}

/** Только канал (отчёты о встречах и т.п. — без чатов клуба). */
export function resolveChannelOnlyDestination(env: EnvShape): PublishDestination {
  const channelId = env.telegramChannelId?.trim() || null;
  return { chats: [], channelId };
}

export function formatPublishDestinationsHint(dest: PublishDestination): string {
  const parts: string[] = [];
  if (dest.channelId) parts.push(`канал (${dest.channelId})`);
  if (dest.chats.length) {
    parts.push(dest.chats.map((c) => `${c.label} (${c.chatId})`).join(", "));
  }
  return parts.length ? parts.join(" и ") : "ни канал, ни чат не настроены (TELEGRAM_CHANNEL_ID, MAIN/TEST, bot_listen)";
}

export function announceDestinationsConfigured(dest: PublishDestination): boolean {
  return Boolean(dest.channelId) || dest.chats.length > 0;
}
