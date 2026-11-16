import type { EnvShape } from "../env.js";

/** ID ветки «Խաղեր» / игр для конкретного чата (тестовый или основной). */
export function gameThreadIdForChat(chatIdStr: string, env: EnvShape): number | undefined {
  if (chatIdStr === env.testChatId) {
    if (env.testGameThreadId != null) return env.testGameThreadId;
  }
  if (env.mainChatId && chatIdStr === env.mainChatId) {
    if (env.mainGameThreadId != null) return env.mainGameThreadId;
  }
  const g = env.gameThreadId;
  return g ?? undefined;
}

export function postThreadOptsForChat(chatIdStr: string, env: EnvShape): { message_thread_id?: number } {
  const tid = gameThreadIdForChat(chatIdStr, env);
  if (tid != null) return { message_thread_id: tid };
  return {};
}

/**
 * Анонсы встреч (/draft_post, lesson announce) — в **общий** чат группы.
 * MAIN_GAME_THREAD_ID только для чат-игр; иначе Telegram: «message thread not found».
 */
export function announceGroupSendExtra(
  _chatIdStr: string,
  _env: EnvShape,
): { message_thread_id?: number } {
  return {};
}
