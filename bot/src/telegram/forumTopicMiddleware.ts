import fs from "node:fs";
import type { Context, Telegraf } from "telegraf";
import type { EnvShape } from "../env.js";
import type { PrismaClient } from "@prisma/client";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractCommandName } from "../admin/privateAuth.js";
import { isTrackedChatAsync } from "../runtimeTracked.js";
import {
  allowedCommandsForTopicTitle,
  forumTopicGateShouldApply,
  loadForumTopicCommandsRelMtime,
  type ForumTopicCommandsConfig,
  resolveForumTopicCommandsPath,
} from "./forumTopicCommandsConfig.js";
import { isForumTopicCommandGateEnabled } from "./forumGateToggle.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const botRootDir = path.resolve(__dirname, "..", "..");

/** Кэш имён тем: chatId:threadId → название (до перезапуска). */
const forumTopicNameCache = new Map<string, string>();

let cachedConfig: { path: string; mtimeMs: number | null; cfg: ForumTopicCommandsConfig | null } | null =
  null;

function configForPath(absPath: string): ForumTopicCommandsConfig | null {
  const { cfg, mtimeMs } = loadForumTopicCommandsRelMtime(absPath);
  cachedConfig = { path: absPath, mtimeMs, cfg };
  return cfg;
}

function getActiveConfigSync(env: EnvShape): ForumTopicCommandsConfig | null {
  const absPath = resolveForumTopicCommandsPath(botRootDir, env.forumTopicCommandsFile);
  try {
    const st = fs.statSync(absPath);
    if (cachedConfig && cachedConfig.path === absPath && cachedConfig.mtimeMs === st.mtimeMs) {
      return cachedConfig.cfg;
    }
    return configForPath(absPath);
  } catch {
    cachedConfig = { path: absPath, mtimeMs: null, cfg: null };
    return null;
  }
}

type TelegramLike = Context["telegram"];

export function threadIdFromContext(ctx: Context): number | undefined {
  const msg = ctx.message ?? ctx.channelPost ?? ctx.editedChannelPost ?? ctx.callbackQuery?.message;
  if (msg && "message_thread_id" in msg && typeof msg.message_thread_id === "number") {
    return msg.message_thread_id;
  }
  return undefined;
}

/**
 * Telegraf в ctx.sendMessage подставляет message_thread_id только если msg.is_topic_message (внутри getThreadId).
 * В теме «Все сообщения» / General и у части клиентов поле message_thread_id есть, а is_topic_message — нет,
 * тогда ответ уходит без темы → попадает в общую ленту. Принудительно пробрасываем номер ветки из входящего сообщения.
 */
export function registerForumContextSendMessageThreadFix(bot: Telegraf): void {
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type !== "supergroup") return next();

    const rawTid = threadIdFromContext(ctx);
    if (rawTid == null) return next();

    const orig = ctx.sendMessage.bind(ctx);
    ctx.sendMessage = (text: string, extra?: Parameters<Context["sendMessage"]>[1]) =>
      orig(text, {
        ...(extra ?? {}),
        message_thread_id: rawTid,
      });

    return next();
  });
}

function patchSendMethodsForThread(
  telegram: TelegramLike,
  ctxChatId: number | undefined,
  threadId: number,
): void {
  if (ctxChatId == null) return;

  function mergeExtra(chatId: number | string, extra: object | undefined): object {
    const ex = { ...(extra ?? {}) } as Record<string, unknown>;
    if (Number(chatId) !== Number(ctxChatId)) return ex;
    if (ex.message_thread_id !== undefined) return ex;
    return { ...ex, message_thread_id: threadId };
  }

  type SendFn = (chatId: number | string, ...args: unknown[]) => Promise<unknown>;

  const wrap2 =
    (orig: SendFn) =>
    (chatId: number | string, a: unknown, extra?: object) =>
      orig(chatId, a, mergeExtra(chatId, extra) as never);
  const wrap3 =
    (orig: SendFn) =>
    (chatId: number | string, a: unknown, b: unknown, extra?: object) =>
      orig(chatId, a, b, mergeExtra(chatId, extra) as never);

  const t = telegram as unknown as Record<string, SendFn | unknown>;

  const sm = t.sendMessage as SendFn;
  if (typeof sm === "function" && !(sm as unknown as { __forumPatched?: boolean }).__forumPatched) {
    const wrapped = wrap2(sm) as typeof telegram.sendMessage & { __forumPatched?: boolean };
    wrapped.__forumPatched = true;
    t.sendMessage = wrapped as unknown as typeof telegram.sendMessage;
  }
  const sp = t.sendPhoto as SendFn;
  if (typeof sp === "function" && !(sp as unknown as { __forumPatched?: boolean }).__forumPatched) {
    const wrapped = wrap2(sp) as typeof telegram.sendPhoto & { __forumPatched?: boolean };
    wrapped.__forumPatched = true;
    t.sendPhoto = wrapped as unknown as typeof telegram.sendPhoto;
  }
  const sd = t.sendDocument as SendFn;
  if (typeof sd === "function" && !(sd as unknown as { __forumPatched?: boolean }).__forumPatched) {
    const wrapped = wrap2(sd) as typeof telegram.sendDocument & { __forumPatched?: boolean };
    wrapped.__forumPatched = true;
    t.sendDocument = wrapped as unknown as typeof telegram.sendDocument;
  }
  const spo = t.sendPoll as SendFn;
  if (typeof spo === "function" && !(spo as unknown as { __forumPatched?: boolean }).__forumPatched) {
    const wrapped = wrap3(spo) as typeof telegram.sendPoll & { __forumPatched?: boolean };
    wrapped.__forumPatched = true;
    t.sendPoll = wrapped as unknown as typeof telegram.sendPoll;
  }
  const cm = t.copyMessage as SendFn;
  if (typeof cm === "function" && !(cm as unknown as { __forumPatched?: boolean }).__forumPatched) {
    const wrapped = wrap3(cm) as typeof telegram.copyMessage & { __forumPatched?: boolean };
    wrapped.__forumPatched = true;
    t.copyMessage = wrapped as unknown as typeof telegram.copyMessage;
  }
}

async function resolveForumTopicNameCached(
  telegram: TelegramLike,
  chatId: number,
  threadId: number,
): Promise<string | null> {
  const key = `${chatId}:${threadId}`;
  const hit = forumTopicNameCache.get(key);
  if (hit !== undefined) return hit;

  try {
    /** getForumTopic есть в Bot API 7+; в типах Telegraf может отсутствовать — вызываем через узкий cast. */
    const r = (await (
      telegram as unknown as {
        callApi(method: string, payload: Record<string, unknown>): Promise<{ name?: string }>;
      }
    ).callApi("getForumTopic", {
      chat_id: chatId,
      message_thread_id: threadId,
    })) as { name?: string };
    const name = r?.name != null ? String(r.name) : null;
    if (name) forumTopicNameCache.set(key, name);
    return name;
  } catch (e) {
    console.warn("[forum-topic] getForumTopic:", e);
    return null;
  }
}

/**
 * В супергруппе с темами все исходящие сообщения в ЭТОТ же чат получают message_thread_id,
 * чтобы ответ не падал в общую ленту «Все сообщения».
 */
export function registerForumReplyInSameTopicMiddleware(bot: Telegraf): void {
  bot.use(async (ctx, next) => {
    const chat = ctx.chat;
    if (!chat || chat.type !== "supergroup") return next();

    const tid = threadIdFromContext(ctx);
    if (tid == null) return next();

    patchSendMethodsForThread(ctx.telegram, chat.id, tid);
    return next();
  });
}

/**
 * Если заполнен forum-topic-commands.txt — команды /… в теме форума разрешены только в указанных секциях.
 * Неверная тема: тихо не обрабатываем (без ответа).
 */
export function registerForumTopicCommandGateMiddleware(bot: Telegraf, env: EnvShape, prisma: PrismaClient): void {
  bot.use(async (ctx, next) => {
    if (!(await isForumTopicCommandGateEnabled(prisma))) return next();

    const chat = ctx.chat;
    if (!chat || chat.type !== "supergroup") return next();
    if (!(await isTrackedChatAsync(chat.id, env, prisma))) return next();

    const cfg = getActiveConfigSync(env);
    if (!cfg || !forumTopicGateShouldApply(cfg)) return next();

    const msg = ctx.message;
    if (!msg || !("text" in msg) || typeof msg.text !== "string") return next();

    const tid = threadIdFromContext(ctx);
    if (tid == null) return next();

    const cmd = extractCommandName(msg.text);
    if (!cmd) return next();

    const topicName = await resolveForumTopicNameCached(ctx.telegram, chat.id, tid);
    if (!topicName) {
      console.warn(
        `[forum-topic] не удалось получить название темы (нужен метод getForumTopic и права бота). Команда /${cmd} не выполнена.`,
      );
      return;
    }

    const allowed = allowedCommandsForTopicTitle(cfg, topicName);
    if (allowed === null) {
      console.info(
        `[forum-topic] игнор: тема «${topicName}» не описана в forum-topic-commands.txt, команда /${cmd}`,
      );
      return;
    }

    if (!allowed.has(cmd.toLowerCase())) {
      console.info(
        `[forum-topic] игнор: в теме «${topicName}» команда /${cmd} не разрешена (см. forum-topic-commands.txt)`,
      );
      return;
    }

    return next();
  });
}
