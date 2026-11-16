/** Флаги getMe: режим тем в личке задаётся в @BotFather → Bot Settings → Threads. */
let privateChatTopicsEnabled = false;
let usersCanCreatePrivateTopics = false;

export function updateBotTopicsFlags(me: {
  has_topics_enabled?: boolean;
  allows_users_to_create_topics?: boolean;
}): void {
  privateChatTopicsEnabled = me.has_topics_enabled === true;
  usersCanCreatePrivateTopics = me.allows_users_to_create_topics === true;
}

export function isPrivateChatTopicsEnabled(): boolean {
  return privateChatTopicsEnabled;
}

export function canUsersCreatePrivateTopics(): boolean {
  return usersCanCreatePrivateTopics;
}

export function botFatherTopicsDisableHint(): string {
  return (
    "⚠️ Сейчас у бота в @BotFather включён «режим тем» (Threaded Mode) — Telegram сам создаёт ветки в личке.\n\n" +
    "Чтобы был один обычный чат без списка тем:\n" +
    "1. Откройте @BotFather\n" +
    "2. Ваш бот → Bot Settings → Threads\n" +
    "3. Выключите Threaded Mode (или запретите пользователям создавать темы)\n\n" +
    "После этого напишите боту /start снова."
  );
}
