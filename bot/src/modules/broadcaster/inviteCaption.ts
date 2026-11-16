import type { CheckinUser } from "./usersCsv.js";
import { inviteMentionForCheckinUser } from "./usersCsv.js";

/** Полный текст приглашения (без обрезки). Отправка — через planPhotoWithText / sendPhoto + follow-up. */
export function buildPersonalInviteCaption(user: CheckinUser, announceText: string): string {
  const mention = inviteMentionForCheckinUser(user);
  const body = announceText.trim();
  return `Բարև, ${mention} ❤️ Лови анонс нашей встречи!\n\n${body}`;
}
