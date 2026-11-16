import { Prisma, type PrismaClient } from "@prisma/client";

export type LessonAnnounceReadySnapshot = {
  text: string;
  fileId: string | null;
  pollQuestion: string | null;
  pollOptions: string[] | null;
};

function pollOptionsFromJson(j: unknown): string[] | null {
  if (!Array.isArray(j)) return null;
  const out = j.filter((x): x is string => typeof x === "string").map((x) => x.trim());
  return out.length > 0 ? out : null;
}

export async function readLessonAnnounceReady(prisma: PrismaClient): Promise<LessonAnnounceReadySnapshot | null> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: {
      lessonAnnounceLastPreviewText: true,
      lessonAnnounceLastPreviewFileId: true,
      lessonAnnounceLastPollQuestion: true,
      lessonAnnounceLastPollOptionsJson: true,
    },
  });
  const text = row?.lessonAnnounceLastPreviewText?.trim() ?? "";
  if (!text) return null;
  const fid = row?.lessonAnnounceLastPreviewFileId?.trim();
  const pq = row?.lessonAnnounceLastPollQuestion?.trim() ?? null;
  const po = pollOptionsFromJson(row?.lessonAnnounceLastPollOptionsJson ?? null);
  return { text, fileId: fid ? fid : null, pollQuestion: pq, pollOptions: po };
}

export async function writeLessonAnnounceReady(
  prisma: PrismaClient,
  text: string,
  fileId: string | null | undefined,
  pollQuestion: string | null | undefined,
  pollOptions: string[] | null | undefined,
): Promise<void> {
  await prisma.contentConfig.update({
    where: { id: 1 },
    data: {
      lessonAnnounceLastPreviewText: text,
      lessonAnnounceLastPreviewFileId: fileId != null && fileId !== "" ? fileId : null,
      lessonAnnounceLastPollQuestion:
        pollQuestion != null && pollQuestion.trim() !== "" ? pollQuestion.trim() : null,
      lessonAnnounceLastPollOptionsJson:
        pollOptions != null && pollOptions.length > 0 ? pollOptions : Prisma.DbNull,
    },
  });
}
