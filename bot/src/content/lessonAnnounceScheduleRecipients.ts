import type { EnvShape } from "../env.js";
import { parseCartelIdsFromJson, resolveBotCreatorTelegramUserId } from "../admin/cartelAuth.js";

/** Создатель из .env (BOT_CREATOR_* или модератор) + доп. id из /lesson_announce_schedule target. */
export function resolveLessonScheduleReminderRecipients(env: EnvShape, extraJson: unknown): number[] {
  const creator = resolveBotCreatorTelegramUserId(env);
  const mod = env.contentModerationTelegramUserId;
  const primary = creator ?? mod ?? null;
  const extras = parseCartelIdsFromJson(extraJson);
  const s = new Set<number>();
  if (primary != null) s.add(primary);
  for (const id of extras) s.add(id);
  return [...s];
}
