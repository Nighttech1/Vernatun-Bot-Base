import { extractCommandName } from "../../admin/privateAuth.js";
import { CB_JOIN_FAMILY } from "../../help/familyMenu.js";

/** Ответ обычным пользователям в личке при попытке использовать функции бота. */
export const GUEST_PRIVATE_ACCESS_DENIED = "Доступ к моим функциям только у Картеля";

/** Единственная команда в личке для не-Картеля (кнопка «Запустить» в Telegram). */
export const GUEST_ALLOWED_PRIVATE_COMMANDS = new Set(["start"]);

export type GuestGateDecision = "pass" | "deny";

export function evaluatePrivateGuestGate(input: {
  chatType?: string;
  isBot?: boolean;
  isCartel: boolean;
  hasPollAnswer: boolean;
  callbackData?: string;
  hasMessage: boolean;
  messageText?: string;
}): GuestGateDecision {
  if (input.chatType !== "private") return "pass";
  if (input.isBot) return "pass";
  if (input.isCartel) return "pass";
  if (input.hasPollAnswer) return "pass";
  if (input.callbackData === CB_JOIN_FAMILY) return "pass";
  if (input.callbackData) return "deny";
  if (!input.hasMessage) return "pass";

  if (input.messageText) {
    const cmd = extractCommandName(input.messageText);
    if (cmd && GUEST_ALLOWED_PRIVATE_COMMANDS.has(cmd)) return "pass";
  }
  return "deny";
}
