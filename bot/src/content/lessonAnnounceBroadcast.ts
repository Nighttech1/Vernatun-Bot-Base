import type { Telegram } from "telegraf";
import type { EnvShape } from "../env.js";
import type { BotListenMode } from "../runtimeTracked.js";
import { announceGroupSendExtra } from "../games/gameThreadRouting.js";
import {
  announceDestinationsConfigured,
  formatPublishDestinationsHint,
  resolveAnnouncePublishDestinations,
} from "../modules/shared/publishTargets.js";
import { saveLastMeetingAnnounceFromPublish } from "../modules/broadcaster/lastMeetingAnnounce.js";
import { sendLessonAnnounceAttendancePoll } from "./lessonAnnounceAttendancePoll.js";

function chunkUtf16(s: string, max: number): string[] {
  if (s.length <= max) return [s];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += max) {
    out.push(s.slice(i, i + max));
  }
  return out;
}

export type LessonAnnounceBroadcastPayload = {
  text: string;
  topicTitle?: string | null;
  fileId: string | null;
  pollQuestion: string;
  pollOptions: readonly string[];
};

async function sendAnnounceBodyToChat(
  telegram: Telegram,
  chatId: number | string,
  body: string,
  fileId: string | null,
  extra: { message_thread_id?: number },
): Promise<void> {
  if (fileId) {
    const caption = body.length <= 1024 ? body : undefined;
    await telegram.sendPhoto(chatId, fileId, caption ? { caption, ...extra } : { ...extra });
    if (!caption) {
      for (const part of chunkUtf16(body, 4096)) {
        await telegram.sendMessage(chatId, part, extra);
      }
    }
  } else {
    for (const part of chunkUtf16(body, 4096)) {
      await telegram.sendMessage(chatId, part, extra);
    }
  }
}

/** Публикует анонс встречи в чаты и канал по режиму bot_listen. */
export async function publishLessonAnnounceBroadcast(
  telegram: Telegram,
  env: EnvShape,
  listenMode: BotListenMode,
  payload: LessonAnnounceBroadcastPayload,
): Promise<{ ok: true; hint: string } | { ok: false; error: string }> {
  const dest = resolveAnnouncePublishDestinations(env, listenMode);
  if (!announceDestinationsConfigured(dest)) {
    return {
      ok: false,
      error:
        "Не задан TELEGRAM_CHANNEL_ID и нет целевых чатов (MAIN_CHAT_ID, TEST_CHAT_ID или режим bot_listen).",
    };
  }

  const body = payload.text.trim();
  const { pollQuestion, pollOptions } = payload;
  const warnings: string[] = [];
  let sent = 0;

  if (dest.channelId) {
    const ch = dest.channelId;
    try {
      await sendAnnounceBodyToChat(telegram, ch, body, payload.fileId, {});
      await sendLessonAnnounceAttendancePoll(telegram, ch, pollQuestion, pollOptions);
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`канал (${ch}): ${msg}`);
    }
  }

  for (const route of dest.chats) {
    const extra = announceGroupSendExtra(String(route.chatId), env);
    try {
      await sendAnnounceBodyToChat(telegram, route.chatId, body, payload.fileId, extra);
      await sendLessonAnnounceAttendancePoll(telegram, route.chatId, pollQuestion, pollOptions, extra);
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`${route.label} (${route.chatId}): ${msg}`);
    }
  }

  if (sent === 0) {
    return { ok: false, error: warnings.join("; ") || "Не удалось отправить ни в одну цель." };
  }

  if (payload.fileId) {
    await saveLastMeetingAnnounceFromPublish({
      text: body,
      topicTitle: payload.topicTitle,
      photoFileId: payload.fileId,
    }).catch((e) => {
      console.warn("[lessonAnnounceBroadcast] saveLastMeetingAnnounce:", e);
    });
  }

  const hint = formatPublishDestinationsHint(dest);
  if (warnings.length) {
    return { ok: true, hint: `${hint}. Частичные ошибки: ${warnings.join("; ")}` };
  }
  return { ok: true, hint };
}

