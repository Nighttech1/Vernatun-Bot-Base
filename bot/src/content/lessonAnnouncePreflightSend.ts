import type { Telegram } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import { readLessonAnnounceReady } from "./lessonAnnounceCache.js";
import { getLessonAnnounceSession } from "./lessonAnnounceSessions.js";
import { sendFullAnnounceDraftPreview, type AnnounceDraftPreview } from "./lessonAnnouncePreview.js";

const PREFLIGHT_HEADER =
  "📋 Префлайт анонса встречи\n" +
  "Так пост увидят в целевом чате клуба (в группу сейчас ничего не отправляется).\n" +
  "Сразу после поста в группу уйдёт **неанонимный** опрос: два варианта (явка да / нет по смыслу), текст от нейросети — ниже тот же опрос для проверки.\n\n";

/**
 * Собирает актуальный черновик из памяти (личный чат пользователя) или из последнего сохранённого в БД варианта.
 */
export async function resolveLessonAnnouncePreflightDraft(
  prisma: PrismaClient,
  telegramUserId: number,
): Promise<AnnounceDraftPreview | null> {
  const live = getLessonAnnounceSession(telegramUserId);
  if (live?.text?.trim()) {
    return {
      text: live.text.trim(),
      fileId: live.fileId,
      pollQuestion: live.pollQuestion,
      pollOptions: live.pollOptions,
    };
  }
  const cached = await readLessonAnnounceReady(prisma);
  if (!cached) return null;
  return {
    text: cached.text,
    fileId: cached.fileId ?? undefined,
    pollQuestion: cached.pollQuestion ?? undefined,
    pollOptions: cached.pollOptions ?? undefined,
  };
}

async function attachBaseImageFallback(
  prisma: PrismaClient,
  base: AnnounceDraftPreview,
): Promise<AnnounceDraftPreview> {
  if (base.fileId || !base.text.trim()) return base;
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { lessonAnnounceBaseImage: true, lessonAnnounceBaseImageMime: true },
  });
  if (!row?.lessonAnnounceBaseImage || row.lessonAnnounceBaseImage.length < 32) return base;
  const mime = row.lessonAnnounceBaseImageMime?.trim() || "image/jpeg";
  return {
    ...base,
    fallbackBaseImage: { buffer: Buffer.from(row.lessonAnnounceBaseImage), mime },
  };
}

/** Префлайт в ЛС: картинка (file_id, иначе шаблон из базы, если есть) + текст. */
export async function sendLessonAnnouncePreflightToUser(
  telegram: Telegram,
  prisma: PrismaClient,
  telegramUserId: number,
  header: string = PREFLIGHT_HEADER,
): Promise<boolean> {
  const draft = await resolveLessonAnnouncePreflightDraft(prisma, telegramUserId);
  if (!draft?.text.trim()) {
    await telegram.sendMessage(
      telegramUserId,
      "Пока нет сохранённого анонса: сначала соберите его командой /lesson_announce (описание встречи), при необходимости добавьте фото.",
    );
    return false;
  }
  const withFallback = await attachBaseImageFallback(prisma, draft);
  await sendFullAnnounceDraftPreview(telegram, telegramUserId, withFallback, {
    header,
    includeAttendancePoll: true,
  });
  return true;
}
