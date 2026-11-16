import assert from "node:assert/strict";
import type { ChatMember } from "telegraf/types";
import {
  isMemberEligibleForRankTag,
  isMemberTagPermissionError,
  isRealChatModeratorAdmin,
  isSilentRankBadgeAdmin,
  readMemberTag,
  shouldUseForumAdminRankBadge,
} from "../src/gamification/customTitleSync.js";
import { telegramRankBadgeFromTitle } from "../src/gamification/ranks.js";

function mockAdmin(partial: Record<string, unknown>): ChatMember {
  return {
    status: "administrator",
    user: { id: 1, is_bot: false, first_name: "Test" },
    can_manage_chat: false,
    can_delete_messages: false,
    can_manage_video_chats: false,
    can_restrict_members: false,
    can_promote_members: false,
    can_change_info: false,
    can_invite_users: true,
    can_post_messages: false,
    can_edit_messages: false,
    can_pin_messages: false,
    can_manage_topics: false,
    is_anonymous: false,
    custom_title: "Зашел на кофе",
    ...partial,
  } as ChatMember;
}

assert.equal(isSilentRankBadgeAdmin(mockAdmin({})), true);
assert.equal(
  isSilentRankBadgeAdmin(mockAdmin({ custom_title: "" })),
  false,
  "empty title = manual admin, do not demote",
);
assert.equal(
  isSilentRankBadgeAdmin(mockAdmin({ can_manage_chat: true, can_pin_messages: true })),
  true,
  "historical silent badge often has manage_chat+pin",
);
assert.equal(
  isSilentRankBadgeAdmin(mockAdmin({ can_delete_messages: true })),
  false,
  "delete rights = real moderator",
);
assert.equal(
  isSilentRankBadgeAdmin(mockAdmin({ can_promote_members: true, custom_title: null })),
  false,
);
assert.equal(isRealChatModeratorAdmin(mockAdmin({ can_promote_members: true })), true);
assert.equal(
  isMemberEligibleForRankTag({
    status: "member",
    user: { id: 2, is_bot: false, first_name: "M" },
  } as ChatMember),
  true,
);
assert.equal(
  isMemberEligibleForRankTag({
    status: "administrator",
    user: { id: 2, is_bot: false, first_name: "M" },
    can_invite_users: true,
  } as ChatMember),
  false,
);

const badge = telegramRankBadgeFromTitle("Гид по долме");
assert.equal(badge, "Гид по долме");
assert.ok([...badge].length <= 16);

assert.equal(
  readMemberTag({
    status: "member",
    user: { id: 3, is_bot: false, first_name: "T" },
    tag: "Гид по долме",
  } as ChatMember),
  "Гид по долме",
);

assert.equal(shouldUseForumAdminRankBadge("supergroup", true), false);
assert.equal(shouldUseForumAdminRankBadge("supergroup", false), false);
assert.equal(shouldUseForumAdminRankBadge("group", true), false);

assert.equal(isMemberTagPermissionError("Bad Request: CHAT_ADMIN_REQUIRED"), true);
assert.equal(isMemberTagPermissionError("Forbidden: not enough rights"), true);
assert.equal(isMemberTagPermissionError("ok"), false);

console.log("OK rank-title-sync:selftest");
