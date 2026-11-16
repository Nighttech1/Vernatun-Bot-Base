import { Telegraf } from "telegraf";
import { env } from "../src/env.js";

const users = [2013508134, 843469266];
const chats = ["-1003832769279", "-1002288783676"];
const bot = new Telegraf(env.botToken);

for (const chatId of chats) {
  console.log("=== chat", chatId);
  for (const uid of users) {
    try {
      const m = await bot.telegram.getChatMember(chatId, uid);
      const any = m as Record<string, unknown>;
      console.log(
        uid,
        JSON.stringify({
          status: m.status,
          title: "custom_title" in m ? m.custom_title : null,
          can_be_edited: any.can_be_edited ?? null,
          can_promote: "can_promote_members" in m ? m.can_promote_members : null,
          can_delete: "can_delete_messages" in m ? m.can_delete_messages : null,
          can_restrict: "can_restrict_members" in m ? m.can_restrict_members : null,
          can_invite: "can_invite_users" in m ? m.can_invite_users : null,
          can_manage_topics: "can_manage_topics" in m ? m.can_manage_topics : null,
        }),
      );
    } catch (e) {
      const msg =
        typeof e === "object" && e && "response" in e
          ? String((e as { response?: { description?: string } }).response?.description)
          : String(e);
      console.log(uid, msg);
    }
  }
}
