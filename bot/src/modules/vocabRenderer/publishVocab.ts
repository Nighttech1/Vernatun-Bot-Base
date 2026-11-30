import { Input, type Telegram } from "telegraf";
import type { EnvShape } from "../../env.js";
import { announceGroupSendExtra } from "../../games/gameThreadRouting.js";
import { resolvePublishDestinations } from "../shared/publishTargets.js";

export type VocabPublishImages = {
  /** Карточка со словами 1–5 (JPEG 1080×1350) */
  imageJpeg1: Buffer;
  /** Карточка со словами 6–10 (JPEG 1080×1350) */
  imageJpeg2: Buffer;
  /** Только вводная фраза поста (без списка слов). */
  postIntro: string;
};

/** Publishes the already approved single PNG. Never regenerates or retries an ambiguous timeout. */
export async function publishSubscriptionVocabApproved(
  telegram: Telegram,
  env: EnvShape,
  payload: { imagePng: Buffer; postIntro: string; topicTitle?: string },
): Promise<{ ok: true; sent: number; warnings?: string } | { ok: false; error: string }> {
  const dest = resolvePublishDestinations(env);
  const targets: { chatId: string | number; thread: { message_thread_id?: number } }[] = [];
  if (dest.channelId) targets.push({ chatId: dest.channelId, thread: {} });
  for (const target of dest.chats) {
    if (!targets.some(t => String(t.chatId) === String(target.chatId))) targets.push({ chatId: target.chatId, thread: announceGroupSendExtra(target.chatId, env) });
  }
  if (!targets.length) return { ok: false, error: "Не настроены назначения публикации." };
  let sent = 0;
  const warnings: string[] = [];
  for (const target of targets) {
    let thread = target.thread;
    let introSent = false;
    try {
      try { await telegram.sendMessage(target.chatId, payload.postIntro, thread); }
      catch (error) {
        if (thread.message_thread_id == null || !isMissingThreadError(error instanceof Error ? error.message : String(error))) throw error;
        thread = {};
        await telegram.sendMessage(target.chatId, payload.postIntro, thread);
      }
      introSent = true;
      await telegram.sendPhoto(target.chatId, Input.fromBuffer(payload.imagePng, "vocab-card.png"), { ...thread, caption: payload.topicTitle });
      sent++;
    } catch {
      warnings.push(`${target.chatId}: ${introSent ? "подводка отправлена, доставка картинки не подтверждена" : "доставка подводки не подтверждена"}; автоматического повтора нет`);
    }
  }
  if (!sent) return { ok: false, error: warnings.join("; ") };
  return warnings.length ? { ok: true, sent, warnings: warnings.join("; ") } : { ok: true, sent };
}

export function buildVocabMediaGroup(
  imageJpeg1: Buffer,
  imageJpeg2: Buffer,
  postIntro: string,
): [
  { type: "photo"; media: ReturnType<typeof Input.fromBuffer>; caption: string },
  { type: "photo"; media: ReturnType<typeof Input.fromBuffer> },
] {
  const caption = postIntro.trim().slice(0, 1024);
  return [
    {
      type: "photo",
      media: Input.fromBuffer(imageJpeg1, "vocab_card_1.jpg"),
      caption,
    },
    {
      type: "photo",
      media: Input.fromBuffer(imageJpeg2, "vocab_card_2.jpg"),
    },
  ];
}

function isMissingThreadError(msg: string): boolean {
  return /message thread not found/i.test(msg);
}

async function sendAlbumWithThreadFallback(
  telegram: Telegram,
  chatId: string | number,
  media: ReturnType<typeof buildVocabMediaGroup>,
  threadOpts: { message_thread_id?: number },
): Promise<void> {
  try {
    await telegram.sendMediaGroup(chatId, media, threadOpts);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (threadOpts.message_thread_id != null && isMissingThreadError(msg)) {
      console.warn(
        `[publishVocab] thread ${threadOpts.message_thread_id} missing in ${chatId} — retry without thread`,
      );
      await telegram.sendMediaGroup(chatId, media, {});
      return;
    }
    throw e;
  }
}

export async function publishVocabApproved(
  telegram: Telegram,
  env: EnvShape,
  payload: VocabPublishImages,
): Promise<{ ok: true; sent: number; warnings?: string } | { ok: false; error: string }> {
  const dest = resolvePublishDestinations(env);
  if (!dest.channelId && dest.chats.length === 0) {
    return { ok: false, error: "Не задан TELEGRAM_CHANNEL_ID и нет целевых чатов." };
  }
  let sent = 0;
  const warnings: string[] = [];
  const media = buildVocabMediaGroup(payload.imageJpeg1, payload.imageJpeg2, payload.postIntro);

  if (dest.channelId) {
    try {
      await sendAlbumWithThreadFallback(telegram, dest.channelId, media, {});
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`канал (${dest.channelId}): ${msg}`);
    }
  }

  for (const t of dest.chats) {
    /** Как анонсы: в общий чат группы, не в тему «Խաղեր» (иначе «message thread not found»). */
    const threadOpts = announceGroupSendExtra(t.chatId, env);
    try {
      await sendAlbumWithThreadFallback(telegram, t.chatId, media, threadOpts);
      sent += 1;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      warnings.push(`${t.label} (${t.chatId}): ${msg}`);
    }
  }

  if (sent === 0) {
    return { ok: false, error: warnings.join("; ") || "Не удалось отправить ни в одну цель." };
  }
  if (warnings.length) {
    return { ok: true, sent, warnings: warnings.join("; ") };
  }
  return { ok: true, sent };
}
