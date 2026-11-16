import type { User } from "@prisma/client";

import { prisma } from "@/lib/db";
import type { TelegramWebAppUser } from "@/lib/telegram/validate-init-data";

export async function upsertUserFromTelegram(
  telegramUser: TelegramWebAppUser,
): Promise<User> {
  return prisma.user.upsert({
    where: { tgId: BigInt(telegramUser.id) },
    create: {
      tgId: BigInt(telegramUser.id),
      username: telegramUser.username ?? null,
      displayName:
        [telegramUser.first_name, telegramUser.last_name]
          .filter(Boolean)
          .join(" ") || null,
    },
    update: {
      username: telegramUser.username ?? null,
      displayName:
        [telegramUser.first_name, telegramUser.last_name]
          .filter(Boolean)
          .join(" ") || null,
    },
  });
}
