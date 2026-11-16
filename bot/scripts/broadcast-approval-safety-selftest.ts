import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Telegraf, Context } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { registerBroadcasterModule, CB_INVITE_SEND_ALL, CB_INVITE_CANCEL } from "../src/modules/broadcaster/registerBroadcaster.js";
import { CB_INVITE_SEND_FREE } from "../src/help/familyMenu.js";
import { saveLastMeetingAnnounceFromPublish } from "../src/modules/broadcaster/lastMeetingAnnounce.js";
import { setInviteAudienceMode } from "../src/modules/broadcaster/inviteAudienceMode.js";
import { upsertCheckinUser } from "../src/modules/broadcaster/usersCsv.js";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-broadcast-approval-"));
const overrides: Record<string, string> = {
  BROADCASTER_USERS_CSV: "users.csv", BROADCASTER_STATS_CSV: "stats.csv", BROADCASTER_STATS_JOURNAL: "stats.jsonl",
  BROADCASTER_LATEST_BROADCAST: "latest.json", BROADCASTER_BROADCAST_HISTORY: "history.json", BROADCASTER_POLL_INDEX: "polls.json",
  BROADCASTER_LAST_ANNOUNCE_META: "announce.json", BROADCASTER_LAST_ANNOUNCE_IMAGE: "announce.png", BROADCASTER_INVITE_AUDIENCE: "audience.json",
};
const previous = Object.fromEntries(Object.keys(overrides).map(key => [key, process.env[key]]));
for (const [key, file] of Object.entries(overrides)) process.env[key] = path.join(directory, file);
const uid = 900000;
const handlers = new Map<string, (ctx: Context) => Promise<void>>();
const sends: { id: number; caption: string }[] = [];
const sentImageBytes: (Buffer | undefined)[] = [];
const replies: string[] = [];
let nextMessage = 10, lastPreview = 0;
const blocked = new Set<number>();
const bot = {
  action: (name: string, handler: (ctx: Context) => Promise<void>) => handlers.set(name, handler), command: () => {}, on: () => {},
  telegram: {
    sendPhoto: async (id: number, photo: unknown, extra: { caption: string }) => { sends.push({ id, caption: extra.caption }); sentImageBytes.push((photo as { source?: Buffer }).source); if (blocked.has(id)) throw Object.assign(new Error("Fixture blocked user"), { response: { error_code: 403 } }); return { message_id: ++nextMessage }; },
    sendMessage: async () => ({ message_id: ++nextMessage }),
    sendPoll: async () => ({ message_id: ++nextMessage, poll: { id: `poll-${nextMessage}` } }),
  },
} as unknown as Telegraf;
const prisma = { contentConfig: { findUnique: async () => null } } as unknown as PrismaClient;
const env = { botCreatorTelegramUserId: uid, broadcasterAdminIds: [], cartelTelegramUserIdsFromEnv: [] } as unknown as EnvShape;
function context(messageId = lastPreview, fromId = uid, chatType = "private"): Context {
  return { from: { id: fromId, first_name: "Fixture" }, chat: { id: fromId, type: chatType }, telegram: bot.telegram,
    callbackQuery: { id: "cb", from: { id: fromId }, message: { message_id: messageId, chat: { id: fromId, type: chatType } }, data: "fixture" },
    answerCbQuery: async () => true, editMessageReplyMarkup: async () => true, editMessageCaption: async () => true,
    reply: async (text: string) => { replies.push(text); return { message_id: ++nextMessage }; },
    replyWithPhoto: async () => { lastPreview = ++nextMessage; return { message_id: lastPreview }; },
  } as unknown as Context;
}
async function preview(text: string) {
  await saveLastMeetingAnnounceFromPublish({ text, photoFileId: "fixture-photo" });
  await handlers.get(CB_INVITE_SEND_FREE)!(context());
  return lastPreview;
}
async function settled() { for (let i = 0; i < 100; i++) { if (replies.some(line => line.includes("Рассылка завершена"))) return; await new Promise(resolve => setTimeout(resolve, 10)); } }
try {
  await upsertCheckinUser(900001, { firstName: "Other fixture" });
  await setInviteAudienceMode("creator_only");
  registerBroadcasterModule(bot, prisma, env);
  const first = await preview("Анонс A, 10.11.2026 20:00");
  const second = await preview("Анонс B, 17.11.2026 20:00");
  await handlers.get(CB_INVITE_SEND_ALL)!(context(first));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(sends.length, 0, "Old preview A must never send the newer draft B");
  await handlers.get(CB_INVITE_CANCEL)!(context(first));
  await setInviteAudienceMode("all");
  await handlers.get(CB_INVITE_SEND_ALL)!(context(second));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(sends.length, 0, "A creator-only preview must not expand to all recipients after audience changes");
  await setInviteAudienceMode("creator_only");
  await Promise.all([handlers.get(CB_INVITE_SEND_ALL)!(context(second)), handlers.get(CB_INVITE_SEND_ALL)!(context(second))]);
  await settled();
  assert.equal(sends.length, 1, "Only the exact current private preview may send once");
  assert.equal(sends[0]!.id, uid);
  assert.ok(sends[0]!.caption.includes("Анонс B"));
  assert.ok(!sends[0]!.caption.includes("Анонс A"));
  replies.length = 0;
  await setInviteAudienceMode("all");
  const allPreview = await preview("Анонс C, 24.11.2026 20:00");
  await upsertCheckinUser(900003, { firstName: "Joined after preview" });
  await handlers.get(CB_INVITE_SEND_ALL)!(context(allPreview, uid, "supergroup"));
  await handlers.get(CB_INVITE_SEND_ALL)!(context(allPreview, 900002));
  assert.equal(sends.length, 1, "Group callbacks and unrelated admins cannot launch this preview");
  blocked.add(900001);
  await handlers.get(CB_INVITE_SEND_ALL)!(context(allPreview));
  await settled();
  assert.equal(sends.length, 3, "Campaign uses only the exact approved recipient snapshot");
  assert.equal(sends.some(send => send.id === 900003), false, "Users added after preview are not silently added to this campaign");
  assert.ok(replies.some(line => line.includes("Доставлено: 1") && line.includes("Не доставлено: 1")), "Blocked recipients are reported once without automatic retry");
  const canceledPreview = await preview("Анонс D, 01.12.2026 20:00");
  await handlers.get(CB_INVITE_CANCEL)!(context(canceledPreview));
  await handlers.get(CB_INVITE_SEND_ALL)!(context(canceledPreview));
  assert.equal(sends.length, 3, "Canceled current preview cannot send");
  replies.length = 0;
  await setInviteAudienceMode("creator_only");
  await saveLastMeetingAnnounceFromPublish({ text: "Анонс E, 08.12.2026 20:00", pngBuffer: Buffer.from("original-approved-image") });
  await handlers.get(CB_INVITE_SEND_FREE)!(context());
  const frozenImagePreview = lastPreview;
  await fs.writeFile(process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE!, "newer-overwritten-image");
  await handlers.get(CB_INVITE_SEND_ALL)!(context(frozenImagePreview));
  await settled();
  assert.equal(sends.length, 4);
  assert.equal(sentImageBytes.at(-1)?.toString(), "original-approved-image", "The approved image bytes must survive shared archive replacement");
  console.log("OK broadcast-approval-safety-selftest: stale preview/cancel and changed audience rejected, exact current approval sends once using mocked private transport");
} finally {
  await handlers.get(CB_INVITE_CANCEL)?.(context());
  for (const [key, value] of Object.entries(previous)) { if (value == null) delete process.env[key]; else process.env[key] = value; }
  await fs.rm(directory, { recursive: true, force: true });
}
