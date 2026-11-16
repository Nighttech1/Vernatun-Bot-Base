import { Telegraf } from "telegraf";
import { env } from "../src/env.js";

const bot = new Telegraf(env.botToken);
const chatId = "-1002288783676";
const users = [2013508134, 843469266, 920196982];

for (const uid of users) {
  const m = await bot.telegram.getChatMember(chatId, uid);
  const any = m as Record<string, unknown>;
  console.log(
    "USER",
    uid,
    JSON.stringify(
      {
        status: m.status,
        custom_title: "custom_title" in m ? m.custom_title : null,
        tag: "tag" in m ? any.tag : null,
        can_be_edited: any.can_be_edited ?? null,
        can_manage_chat: any.can_manage_chat ?? null,
        can_change_info: any.can_change_info ?? null,
        can_delete_messages: any.can_delete_messages ?? null,
        can_invite_users: any.can_invite_users ?? null,
        can_restrict_members: any.can_restrict_members ?? null,
        can_pin_messages: any.can_pin_messages ?? null,
        can_promote_members: any.can_promote_members ?? null,
        can_manage_topics: any.can_manage_topics ?? null,
        can_manage_video_chats: any.can_manage_video_chats ?? null,
        can_manage_tags: any.can_manage_tags ?? null,
      },
      null,
      2,
    ),
  );
}

const me = await bot.telegram.getMe();
const botM = await bot.telegram.getChatMember(chatId, me.id);
console.log("BOT", JSON.stringify(botM, null, 2));

const admins = await bot.telegram.getChatAdministrators(chatId);
console.log("admin_count_humans", admins.filter((a) => !a.user.is_bot).length);
