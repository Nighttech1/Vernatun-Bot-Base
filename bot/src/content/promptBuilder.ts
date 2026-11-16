import {
  CLUB_POST_BASE_PROMPT,
  CLUB_POST_FORBIDDEN_TOPICS,
  NEWS_MODULE_SMM_PROMPT,
} from "./systemPrompt.js";

/**
 * Полный system prompt: база + запрет политики/религии + опционально текст из БД (панель бота).
 */
export function buildClubPostSystemPrompt(promptAppend?: string | null): string {
  let out = `${CLUB_POST_BASE_PROMPT}\n\n${CLUB_POST_FORBIDDEN_TOPICS}`;
  const extra = promptAppend?.trim();
  if (extra) {
    out += `\n\nДополнительные инструкции администратора клуба (имеют приоритет при непротиворечии закону и безопасности):\n${extra}`;
  }
  return out;
}

/**
 * Промпт для постов из RSS: модуль SMM «куда сходить» + ограничения клуба + доп. инструкции из БД.
 */
export function buildNewsModuleSystemPrompt(promptAppend?: string | null): string {
  let out = `${NEWS_MODULE_SMM_PROMPT}\n\n${CLUB_POST_FORBIDDEN_TOPICS}`;
  const extra = promptAppend?.trim();
  if (extra) {
    out += `\n\nДополнительные инструкции администратора (не ослабляют фильтр и запрет политики/религии):\n${extra}`;
  }
  return out;
}
