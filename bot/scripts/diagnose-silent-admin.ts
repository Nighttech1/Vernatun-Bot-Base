import { Telegraf } from "telegraf";
import { env } from "../src/env.js";
import { isSilentRankBadgeAdmin } from "../src/gamification/customTitleSync.js";
import { RANKS } from "../src/gamification/ranks.js";

const bot = new Telegraf(env.botToken);
const m = await bot.telegram.getChatMember("-1002288783676", 459023491);
console.log(JSON.stringify(m, null, 2));
const title = "custom_title" in m ? String(m.custom_title ?? "") : "";
console.log("title", JSON.stringify(title));
console.log(
  "inSet",
  RANKS.some((r) => r.title === title),
  "titlesSample",
  RANKS.slice(0, 3).map((r) => r.title),
);
console.log("silent?", isSilentRankBadgeAdmin(m));
if (m.status === "administrator") {
  const flags = [
    "can_manage_chat",
    "can_delete_messages",
    "can_manage_video_chats",
    "can_restrict_members",
    "can_promote_members",
    "can_change_info",
    "can_invite_users",
    "can_pin_messages",
    "can_manage_topics",
    "can_post_stories",
    "can_edit_stories",
    "can_delete_stories",
    "is_anonymous",
  ] as const;
  for (const f of flags) {
    console.log(f, (m as Record<string, unknown>)[f]);
  }
}
