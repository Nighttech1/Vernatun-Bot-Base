import type { Telegram } from "telegraf";

type TelegramCallApi = {
  callApi(
    method: string,
    params: { chat_id: number; user_id: number; tag: string },
  ): Promise<true>;
};

/** Нативная плашка участника супергруппы (Bot API: setChatMemberTag). */
export async function setChatMemberRankTag(
  telegram: Telegram,
  chatId: number,
  userId: number,
  tag: string,
): Promise<void> {
  await (telegram as unknown as TelegramCallApi).callApi("setChatMemberTag", {
    chat_id: chatId,
    user_id: userId,
    tag,
  });
}
