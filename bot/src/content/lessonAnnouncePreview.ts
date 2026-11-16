import type { Telegram } from "telegraf";
import { Input } from "telegraf";
import {
  normalizePollForTelegram,
  sendLessonAnnounceAttendancePoll,
} from "./lessonAnnounceAttendancePoll.js";

export type AnnounceDraftPreview = {
  fileId?: string;
  text: string;
  /** Если нет file_id — для префлайта можно показать сохранённый шаблон картинки из базы. */
  fallbackBaseImage?: { buffer: Buffer; mime: string };
  /** Вопрос и варианты опроса (ИИ или из кэша); для префлайта/группы нормализуются. */
  pollQuestion?: string;
  pollOptions?: string[];
};

export type AnnouncePreviewSendOpts = {
  /** Заголовок перед текстом анонса (по умолчанию — черновик для ручной отправки). */
  header?: string;
  /** После превью поста — тот же опрос «приду / не приду», что уйдёт в группу. */
  includeAttendancePoll?: boolean;
};

const DEFAULT_HEADER =
  "📋 Полный черновик поста\n" +
  "В группу ничего не ушло — публикация только по /lesson_announce_send.\n\n";

const PHOTO_CAP_SHORT = "📋 Полный черновик: текст в следующих сообщениях (подпись к фото ограничена 1024 симв.).";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Разбить длинный текст на сообщения ≤ maxLen (Telegram лимит 4096). */
function chunkUtf16(s: string, maxLen: number): string[] {
  if (s.length <= maxLen) return [s];
  const out: string[] = [];
  for (let i = 0; i < s.length; i += maxLen) {
    out.push(s.slice(i, i + maxLen));
  }
  return out;
}

/**
 * Отправить в тот же чат с пользователем полный предпросмотр: как уйдёт пост (фото+подпись или только текст).
 */
export async function sendFullAnnounceDraftPreview(
  telegram: Telegram,
  adminUserId: number,
  draft: AnnounceDraftPreview,
  opts?: AnnouncePreviewSendOpts,
): Promise<void> {
  const header = opts?.header ?? DEFAULT_HEADER;
  const text = draft.text.trim();
  if (!text) {
    await telegram.sendMessage(adminUserId, `${header}(текст черновика пуст)`);
    return;
  }

  const maybePoll = async (): Promise<void> => {
    if (!opts?.includeAttendancePoll) return;
    const { question, options } = normalizePollForTelegram(draft.pollQuestion, draft.pollOptions);
    await sendLessonAnnounceAttendancePoll(telegram, adminUserId, question, options);
  };

  const photoSource: { kind: "file_id"; id: string } | { kind: "buffer"; buf: Buffer; mime: string } | null =
    draft.fileId
      ? { kind: "file_id", id: draft.fileId }
      : draft.fallbackBaseImage
        ? { kind: "buffer", buf: draft.fallbackBaseImage.buffer, mime: draft.fallbackBaseImage.mime }
        : null;

  if (photoSource) {
    const combined = `${header}${text}`;
    if (photoSource.kind === "file_id") {
      if (combined.length <= 1024) {
        await telegram.sendPhoto(adminUserId, photoSource.id, { caption: combined });
      } else {
        await telegram.sendPhoto(adminUserId, photoSource.id, { caption: PHOTO_CAP_SHORT });
        for (const part of chunkUtf16(`${header}${text}`, 4096)) {
          await telegram.sendMessage(adminUserId, part);
          await sleep(40);
        }
      }
    } else {
      const file = Input.fromBuffer(photoSource.buf, "lesson-announce-preview.png");
      if (combined.length <= 1024) {
        await telegram.sendPhoto(adminUserId, file, { caption: combined });
      } else {
        await telegram.sendPhoto(adminUserId, file, { caption: PHOTO_CAP_SHORT });
        for (const part of chunkUtf16(`${header}${text}`, 4096)) {
          await telegram.sendMessage(adminUserId, part);
          await sleep(40);
        }
      }
    }
    await maybePoll();
    return;
  }

  const full = `${header}${text}`;
  const parts = chunkUtf16(full, 4096);
  for (const part of parts) {
    await telegram.sendMessage(adminUserId, part);
    await sleep(40);
  }
  await maybePoll();
}
