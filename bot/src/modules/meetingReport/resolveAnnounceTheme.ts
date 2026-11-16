import type { PrismaClient } from "@prisma/client";
import { readLessonAnnounceReady } from "../../content/lessonAnnounceCache.js";
import { loadLastMeetingAnnounceText } from "../broadcaster/lastMeetingAnnounce.js";

export type LastAnnounceTheme = {
  text: string;
  source: "file" | "db";
  publishedAt?: string;
};

/**
 * Тема для отчёта: сначала диск (после публикации модуля 1), иначе кэш lesson announce в БД.
 */
export async function resolveLastAnnounceTheme(
  prisma: PrismaClient,
): Promise<LastAnnounceTheme | null> {
  const fromFile = await loadLastMeetingAnnounceText();
  if (fromFile?.announceText.trim()) {
    return {
      text: fromFile.announceText.trim(),
      source: "file",
      publishedAt: fromFile.publishedAt || undefined,
    };
  }
  const cached = await readLessonAnnounceReady(prisma);
  const text = cached?.text?.trim() ?? "";
  if (!text) return null;
  return { text, source: "db" };
}
