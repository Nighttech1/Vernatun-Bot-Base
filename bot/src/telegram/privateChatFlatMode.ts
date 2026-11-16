import type { Context, Telegraf } from "telegraf";

/** Убирает идентификаторы тем — ответ уходит в общую ленту лички, без веток. */
export function stripMessageThreadId(extra: object | undefined): Record<string, unknown> {
  if (!extra) return {};
  const ex = { ...extra } as Record<string, unknown>;
  delete ex.message_thread_id;
  delete ex.direct_messages_topic_id;
  return ex;
}

/** Личный чат с пользователем: положительный chat_id (группы — отрицательные). */
export function isPrivateUserChatId(chatId: number | string): boolean {
  return Number(chatId) > 0;
}

type TelegramLike = Context["telegram"];

type SendFn = (chatId: number | string, ...args: unknown[]) => Promise<unknown>;

function installPrivateFlatLayer(telegram: TelegramLike, method: string, arity: 2 | 3): void {
  const t = telegram as unknown as Record<string, SendFn | unknown>;
  const orig = t[method] as SendFn | undefined;
  if (typeof orig !== "function") return;
  if ((orig as unknown as { __privateFlatLayer?: boolean }).__privateFlatLayer) return;

  const bound = orig.bind(telegram) as SendFn;

  const wrap2 =
    (fn: SendFn) =>
    (chatId: number | string, a: unknown, extra?: object) => {
      const merged = isPrivateUserChatId(chatId) ? stripMessageThreadId(extra) : { ...(extra ?? {}) };
      return fn(chatId, a, merged as never);
    };
  const wrap3 =
    (fn: SendFn) =>
    (chatId: number | string, a: unknown, b: unknown, extra?: object) => {
      const merged = isPrivateUserChatId(chatId) ? stripMessageThreadId(extra) : { ...(extra ?? {}) };
      return fn(chatId, a, b, merged as never);
    };

  const wrapped = (arity === 3 ? wrap3(bound) : wrap2(bound)) as SendFn & { __privateFlatLayer?: boolean };
  wrapped.__privateFlatLayer = true;
  t[method] = wrapped as unknown as typeof orig;
}

/** Один раз на bot.telegram: для chat_id > 0 не передаём message_thread_id в API. */
export function installPrivateFlatTelegramSends(telegram: TelegramLike): void {
  for (const method of ["sendMessage", "sendPhoto", "sendDocument", "sendVideo"] as const) {
    installPrivateFlatLayer(telegram, method, 2);
  }
  installPrivateFlatLayer(telegram, "sendPoll", 3);
  installPrivateFlatLayer(telegram, "copyMessage", 3);
}

function patchContextReplyMethods(ctx: Context, chatId: number): void {
  const sendFlat = (text: string, extra?: object) =>
    ctx.telegram.sendMessage(chatId, text, stripMessageThreadId(extra));

  if (!(ctx.reply as unknown as { __privateFlatPatched?: boolean }).__privateFlatPatched) {
    const wrapped = sendFlat as typeof ctx.reply & { __privateFlatPatched?: boolean };
    wrapped.__privateFlatPatched = true;
    ctx.reply = wrapped;
  }

  if (!(ctx.sendMessage as unknown as { __privateFlatPatched?: boolean }).__privateFlatPatched) {
    const wrapped = sendFlat as typeof ctx.sendMessage & { __privateFlatPatched?: boolean };
    wrapped.__privateFlatPatched = true;
    ctx.sendMessage = wrapped;
  }

  const wrapMedia =
    (method: "sendPhoto" | "sendDocument") =>
    (...args: [media: never, extra?: object]) =>
      ctx.telegram[method](chatId, args[0], stripMessageThreadId(args[1]) as never);

  if (!(ctx.sendPhoto as unknown as { __privateFlatPatched?: boolean }).__privateFlatPatched) {
    const wrapped = wrapMedia("sendPhoto") as typeof ctx.sendPhoto & { __privateFlatPatched?: boolean };
    wrapped.__privateFlatPatched = true;
    ctx.sendPhoto = wrapped;
  }

  if (!(ctx.sendDocument as unknown as { __privateFlatPatched?: boolean }).__privateFlatPatched) {
    const wrapped = wrapMedia("sendDocument") as typeof ctx.sendDocument & {
      __privateFlatPatched?: boolean;
    };
    wrapped.__privateFlatPatched = true;
    ctx.sendDocument = wrapped;
  }
}

/**
 * В личке с ботом не используем message_thread_id: все ответы — в одну общую переписку.
 * Иначе при включённом «режиме тем» у бота Telegram создаёт отдельную ветку на каждое сообщение.
 */
export function registerPrivateChatFlatModeMiddleware(bot: Telegraf): void {
  installPrivateFlatTelegramSends(bot.telegram);

  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type !== "private") return next();

    patchContextReplyMethods(ctx, chat.id);
    return next();
  });
}
