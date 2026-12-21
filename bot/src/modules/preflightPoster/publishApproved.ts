import { Input, type Telegram } from "telegraf";
import type { EnvShape } from "../../env.js";
import { announceGroupSendExtra } from "../../games/gameThreadRouting.js";
import type { BotListenMode } from "../../runtimeTracked.js";
import { saveLastMeetingAnnounceFromPublish } from "../broadcaster/lastMeetingAnnounce.js";
import {
  announceDestinationsConfigured,
  resolveAnnouncePublishDestinations,
} from "../shared/publishTargets.js";
import { planPhotoWithText } from "../shared/telegramLongCaption.js";
import { QUESTIONS_ADMIN_CHAT_ID } from "./meetingDiscussion.js";

async function sendAnnouncePhotoWithText(
  telegram: Telegram,
  chatId: number | string,
  imagePng: Buffer,
  postText: string,
  extra: { message_thread_id?: number } = {},
): Promise<void> {
  const photo = Input.fromBuffer(imagePng, "announce.png");
  const plan = planPhotoWithText(postText);
  if (plan.mode === "caption") {
    await telegram.sendPhoto(chatId, photo, { caption: plan.caption, ...extra });
    return;
  }
  await telegram.sendPhoto(chatId, photo, { caption: plan.photoCaption, ...extra });
  for (const part of plan.bodyParts) {
    await telegram.sendMessage(chatId, part, extra);
  }
}

export async function publishAnnounceApproved(
  telegram: Telegram,
  env: EnvShape,
  listenMode: BotListenMode,
  postText: string,
  imagePng: Buffer,
  topicTitle?: string | null,
  approvedAt = new Date().toISOString(),
): Promise<{ ok: true; sent: number; warnings?: string; testOnly?: true } | { ok: false; error: string }> {
  const dest = resolveAnnouncePublishDestinations(env, listenMode);
  if (!announceDestinationsConfigured(dest)) {
    return {
      ok: false,
      error: "Не задан TELEGRAM_CHANNEL_ID и нет целевых чатов (MAIN/TEST, bot_listen).",
    };
  }

  let sent = 0;
  let realPublication = false;
  const warnings: string[] = [];

  if (dest.channelId) {
    try {
      await sendAnnouncePhotoWithText(telegram, dest.channelId, imagePng, postText);
      realPublication = true;
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`канал (${dest.channelId}): ${msg}`);
    }
  }

  for (const t of dest.chats) {
    const extra = announceGroupSendExtra(t.chatId, env);
    try {
      await sendAnnouncePhotoWithText(telegram, t.chatId, imagePng, postText, extra);
      if (t.chatId === env.mainChatId || t.chatId === String(QUESTIONS_ADMIN_CHAT_ID)) realPublication = true;
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`${t.label} (${t.chatId}): ${msg}`);
    }
  }

  if (sent === 0) {
    return { ok: false, error: warnings.join("; ") || "Не удалось отправить ни в одну цель." };
  }
  if (realPublication) await saveLastMeetingAnnounceFromPublish({ text: postText, topicTitle, approvedAt, pngBuffer: imagePng }).catch((e) => {
    console.warn("[publishApproved] saveLastMeetingAnnounce:", e);
  });

  return { ok: true, sent, ...(realPublication ? {} : { testOnly: true }),
    ...(warnings.length ? { warnings: warnings.join("; ") } : {}) };
}
