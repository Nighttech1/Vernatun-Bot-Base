export const INVITE_MEETING_POLL_QUESTION = "Придёшь к нам?";
export const INVITE_MEETING_POLL_OPTIONS = ["Конечно!", "В этот раз не смогу("] as const;

/** Плата за вход на отдельные встречи (пока без проверки перевода). */
export const INVITE_MEETING_ENTRY_FEE_RUB = 400;
export const INVITE_PAYMENT_PHONE = "+79775570001";
export const INVITE_PAYMENT_BANK_LABEL = "ТБанк";

export const INVITE_PAYMENT_INSTRUCTIONS_TEXT =
  `На эту встречу вход стоит ${INVITE_MEETING_ENTRY_FEE_RUB} рублей. ` +
  `Просьба перевести средства по номеру: ${INVITE_PAYMENT_PHONE} (${INVITE_PAYMENT_BANK_LABEL})`;

export const INVITE_YES_CONFIRM_TEXT = "Отлично! Ждём тебя!";
export const INVITE_NO_CONFIRM_TEXT = "Жаль! Будем ждать тебя в следующий раз!";
export const INVITE_PAID_DONE_BUTTON_TEXT = "Готово!";

/** callback_data: invite_paid:<broadcastId> */
export const CB_INVITE_PAID_DONE_PREFIX = "invite_paid:";

export function invitePaidDoneCallbackData(broadcastId: string): string {
  return `${CB_INVITE_PAID_DONE_PREFIX}${broadcastId}`;
}

export function parseInvitePaidDoneBroadcastId(data: string): string | null {
  if (!data.startsWith(CB_INVITE_PAID_DONE_PREFIX)) return null;
  const id = data.slice(CB_INVITE_PAID_DONE_PREFIX.length).trim();
  return id || null;
}
