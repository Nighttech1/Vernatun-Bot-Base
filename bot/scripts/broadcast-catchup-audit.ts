/** Read-only audit reproducer: isolated files and mocked transport only, not a production job. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Telegram } from "telegraf";
import type { EnvShape } from "../src/env.js";
import { setLatestInviteBroadcastId } from "../src/modules/broadcaster/latestInviteBroadcast.js";
import { saveLastMeetingAnnounceFromPublish } from "../src/modules/broadcaster/lastMeetingAnnounce.js";
import { setInviteAudienceMode } from "../src/modules/broadcaster/inviteAudienceMode.js";
import { trySendCatchUpInviteToNewMember } from "../src/modules/broadcaster/catchUpInvite.js";
import { lookupInvitePoll } from "../src/modules/broadcaster/invitePollRegistry.js";
import { captureInviteContent } from "../src/modules/broadcaster/inviteContentFingerprint.js";
const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-catchup-audit-"));
const paths = { BROADCASTER_LATEST_BROADCAST: "latest.json", BROADCASTER_BROADCAST_HISTORY: "history.json", BROADCASTER_POLL_INDEX: "polls.json", BROADCASTER_LAST_ANNOUNCE_META: "announce.json", BROADCASTER_LAST_ANNOUNCE_IMAGE: "announce.png", BROADCASTER_INVITE_AUDIENCE: "audience.json" };
const old = Object.fromEntries(Object.keys(paths).map(key => [key, process.env[key]]));
for (const [key, file] of Object.entries(paths)) process.env[key] = path.join(root, file);
try {
  await setInviteAudienceMode("all");
  const original = { announceText: "Анонс A, 10 ноября 2099, с оплатой", photoFileId: "photo-A" };
  const captured = await captureInviteContent(original);
  await setLatestInviteBroadcastId("campaign-A", { deliveredCount: 1, meetingDateYmd: "2099-11-10", requiresPayment: true, audienceMode: "all", sourceFingerprint: captured.sourceFingerprint });
  await saveLastMeetingAnnounceFromPublish({ text: "Новый анонс B, 17 ноября 2099, без оплаты", photoFileId: "photo-B" });
  const captions: string[] = [];
  const transport = { sendPhoto: async (_id: number, _photo: unknown, extra: { caption: string }) => { captions.push(extra.caption); return {}; }, sendPoll: async () => ({ poll: { id: "audit-poll" } }) } as unknown as Telegram;
  const user = { userId: 900001, username: "fixture", firstName: "Fixture", joinedDate: "2099-11-01" };
  const env = { botCreatorTelegramUserId: 900000 } as EnvShape;
  const sent = await trySendCatchUpInviteToNewMember(transport, user, env);
  assert.equal(sent, false, "Campaign A must not send newer archive B");
  assert.equal(captions.length, 0);
  await saveLastMeetingAnnounceFromPublish({ text: original.announceText, photoFileId: original.photoFileId });
  assert.equal(await trySendCatchUpInviteToNewMember(transport, user, env), true, "An exact campaign/content match remains deliverable");
  const poll = await lookupInvitePoll("audit-poll");
  assert.equal(captions.length, 1);
  await fs.unlink(process.env.BROADCASTER_LATEST_BROADCAST!);
  await saveLastMeetingAnnounceFromPublish({ text: original.announceText, photoFileId: original.photoFileId });
  await setLatestInviteBroadcastId("creator-test", { meetingDateYmd: "2099-11-10", audienceMode: "creator_only", sourceFingerprint: captured.sourceFingerprint });
  assert.equal(await trySendCatchUpInviteToNewMember(transport, user, env), false, "A creator-only test cannot expand to new family members after global mode changes");
  assert.ok(captions[0]!.includes("Анонс A"));
  assert.equal(poll?.broadcastId, "campaign-A");
  assert.equal(poll?.requiresPayment, true);
  await setLatestInviteBroadcastId("legacy", { meetingDateYmd: "2099-11-10", audienceMode: "all" });
  assert.equal(await trySendCatchUpInviteToNewMember(transport, user, env), false, "Legacy campaigns without a fingerprint fail closed");
  const imagePath = path.join(root, "shared.png");
  await fs.writeFile(imagePath, "photo-original");
  const imageOriginal = await captureInviteContent({ announceText: original.announceText, localImagePath: imagePath });
  await setLatestInviteBroadcastId("bytes", { meetingDateYmd: "2099-11-10", audienceMode: "all", sourceFingerprint: imageOriginal.sourceFingerprint });
  await saveLastMeetingAnnounceFromPublish({ text: original.announceText, pngBuffer: Buffer.from("photo-replaced") });
  assert.equal(await trySendCatchUpInviteToNewMember(transport, user, env), false, "Changed image bytes reject catch-up even when text/date match");
  assert.equal(captions.length, 1);
  console.log("OK broadcast-catchup-audit: campaign/archive A-B mismatch, image replacement and missing legacy fingerprint reject; exact immutable source retains payment/poll identity; mocked Telegram only");
} finally {
  for (const [key, value] of Object.entries(old)) { if (value == null) delete process.env[key]; else process.env[key] = value; }
  await fs.rm(root, { recursive: true, force: true });
}
