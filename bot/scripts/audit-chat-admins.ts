import { Telegraf } from "telegraf";
import { PrismaClient } from "@prisma/client";
import { env } from "../src/env.js";
import { loadCartelIds, resolveBotCreatorTelegramUserId } from "../src/admin/cartelAuth.js";
import { isSilentRankBadgeAdmin } from "../src/gamification/customTitleSync.js";

async function main(): Promise<void> {
  const bot = new Telegraf(env.botToken);
  const prisma = new PrismaClient();
  const chats = ["-1003832769279", "-1002288783676"];
  const creator = resolveBotCreatorTelegramUserId(env);
  const cartel = new Set<number>([...env.cartelTelegramUserIdsFromEnv, ...(await loadCartelIds(prisma))]);
  if (creator != null) cartel.add(creator);
  console.log("protected", [...cartel].join(","));

  for (const chatId of chats) {
    console.log("CHAT", chatId);
    const admins = await bot.telegram.getChatAdministrators(chatId);
    for (const a of admins) {
      if (a.user.is_bot) continue;
      console.log(
        JSON.stringify({
          id: a.user.id,
          username: a.user.username ?? null,
          status: a.status,
          title: "custom_title" in a ? a.custom_title ?? null : null,
          silent: isSilentRankBadgeAdmin(a),
          prot: cartel.has(a.user.id),
          invite: a.status === "administrator" ? a.can_invite_users : null,
          delete: a.status === "administrator" ? a.can_delete_messages : null,
          promote: a.status === "administrator" ? a.can_promote_members : null,
          editable: "can_be_edited" in a ? a.can_be_edited : null,
        }),
      );
    }
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
