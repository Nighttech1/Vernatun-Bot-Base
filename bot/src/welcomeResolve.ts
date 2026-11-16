import type { PrismaClient } from "@prisma/client";
import { loadBotAddedToChatWelcome } from "./welcomeClubText.js";

/**
 * Текст приветствия для /say_hi и при добавлении бота: сначала из БД (если задан), иначе из файла.
 */
export async function resolveClubWelcomePlainText(prisma: PrismaClient): Promise<string> {
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { clubWelcomeMessageOverride: true },
  });
  const o = row?.clubWelcomeMessageOverride?.trim();
  if (o && o.length > 0) return o;
  return loadBotAddedToChatWelcome();
}
