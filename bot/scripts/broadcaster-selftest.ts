import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  countResponsesForBroadcast,
  ensureBroadcastStatsCsv,
  getBroadcastResponse,
  getPollStatsForBroadcast,
  recordBroadcastResponse,
} from "../src/modules/broadcaster/broadcastStatsCsv.js";
import {
  getLatestInviteBroadcastMeta,
  setLatestInviteBroadcastId,
} from "../src/modules/broadcaster/latestInviteBroadcast.js";
import {
  loadLastMeetingAnnounce,
  saveLastMeetingAnnounceFromPublish,
} from "../src/modules/broadcaster/lastMeetingAnnounce.js";
import {
  CHECKIN_START_TEXT,
  CHECKIN_START_TEXT_ARMENIAN,
  CHECKIN_START_TEXT_RUSSIAN,
  resolveFamilyCheckinReplies,
} from "../src/modules/broadcaster/registerBroadcaster.js";
import { resolveInviteRecipients } from "../src/modules/broadcaster/inviteRecipients.js";
import {
  countCheckinUsers,
  displayNameForCheckinUser,
  ensureUsersCsv,
  listCheckinUsers,
  upsertCheckinUser,
} from "../src/modules/broadcaster/usersCsv.js";
import { readCsvFile } from "../src/modules/shared/csvIO.js";

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "broadcaster-selftest-"));
const usersPath = path.join(tmpRoot, "users.csv");
const statsPath = path.join(tmpRoot, "broadcast_stats.csv");
const latestPath = path.join(tmpRoot, "latest_invite_broadcast.json");
const lastAnnounceMeta = path.join(tmpRoot, "last_meeting_announce.json");
const lastAnnounceImage = path.join(tmpRoot, "last_meeting_announce.png");

process.env.BROADCASTER_USERS_CSV = usersPath;
process.env.BROADCASTER_STATS_CSV = statsPath;
process.env.BROADCASTER_LATEST_BROADCAST = latestPath;
process.env.BROADCASTER_LAST_ANNOUNCE_META = lastAnnounceMeta;
process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = lastAnnounceImage;

await ensureUsersCsv();
await ensureBroadcastStatsCsv();

const isNew1 = await upsertCheckinUser(900001, { username: "test_user", firstName: "Тест" });
const isNew2 = await upsertCheckinUser(900001, { username: "test_user", firstName: "Тест" });
if (!isNew1 || isNew2) {
  console.error("FAIL upsertCheckinUser dedup", { isNew1, isNew2 });
  process.exit(1);
}

const recipients = resolveInviteRecipients(2013508134, { firstName: "Админ" }, [
  { userId: 900001, username: "test_user", firstName: "Тест" },
]);
if (recipients.length !== 2) {
  console.error("FAIL resolveInviteRecipients should include admin", recipients);
  process.exit(1);
}
if (!recipients.some((r) => r.userId === 2013508134)) {
  console.error("FAIL admin not in recipients");
  process.exit(1);
}

const u0 = recipients.find((r) => r.userId === 900001)!;
if (displayNameForCheckinUser(u0) !== "Тест") {
  console.error("FAIL displayNameForCheckinUser", u0);
  process.exit(1);
}

const count = await countCheckinUsers();
const users = await listCheckinUsers();
if (count < 1 || users.length < 1) {
  console.error("FAIL count/list checkin users", { count, users });
  process.exit(1);
}

const bid = "testbid1";
await recordBroadcastResponse(bid, 900001, "yes", { confirmationSent: true });
await recordBroadcastResponse(bid, 900002, "no");
const existing = await getBroadcastResponse(bid, 900001);
if (!existing?.confirmationSent) {
  console.error("FAIL confirmation_sent flag", existing);
  process.exit(1);
}

await recordBroadcastResponse(bid, 900001, "no", { confirmationSent: true });
const afterChange = await getBroadcastResponse(bid, 900001);
if (afterChange?.response !== "no" || !afterChange.confirmationSent) {
  console.error("FAIL response update", afterChange);
  process.exit(1);
}

const statsRows = (await readCsvFile(statsPath)).rows;
const tallies = countResponsesForBroadcast(statsRows, bid);
if (tallies.yes !== 0 || tallies.no !== 2) {
  console.error("FAIL broadcast stats tallies", tallies);
  process.exit(1);
}

await recordBroadcastResponse(bid, 900003, "yes");
const pollStats = await getPollStatsForBroadcast(bid);
if (pollStats.yes !== 1 || pollStats.no !== 2 || pollStats.answered !== 3) {
  console.error("FAIL getPollStatsForBroadcast", pollStats);
  process.exit(1);
}

await setLatestInviteBroadcastId(bid, { deliveredCount: 5, meetingDateYmd: "2026-12-31" });
const latestMeta = await getLatestInviteBroadcastMeta();
if (latestMeta?.broadcastId !== bid || latestMeta.deliveredCount !== 5) {
  console.error("FAIL latest invite broadcast meta", latestMeta);
  process.exit(1);
}
if (latestMeta.meetingDateYmd !== "2026-12-31") {
  console.error("FAIL latest meetingDateYmd", latestMeta);
  process.exit(1);
}
if (latestMeta.requiresPayment !== false) {
  console.error("FAIL latest requiresPayment default", latestMeta);
  process.exit(1);
}

await setLatestInviteBroadcastId(bid, {
  deliveredCount: 5,
  meetingDateYmd: "2026-12-31",
  requiresPayment: true,
});
const paidMeta = await getLatestInviteBroadcastMeta();
if (paidMeta?.requiresPayment !== true) {
  console.error("FAIL latest requiresPayment true", paidMeta);
  process.exit(1);
}

const png = Buffer.from("fake-png-bytes");
await saveLastMeetingAnnounceFromPublish({
  text: "Тестовый анонс встречи",
  pngBuffer: png,
});
const lastAnn = await loadLastMeetingAnnounce();
if (!lastAnn?.announceText.includes("Тестовый") || !lastAnn.localImagePath) {
  console.error("FAIL lastMeetingAnnounce", lastAnn);
  process.exit(1);
}

if (!CHECKIN_START_TEXT.includes(CHECKIN_START_TEXT_ARMENIAN)) {
  console.error("FAIL CHECKIN_START_TEXT missing Armenian");
  process.exit(1);
}
if (CHECKIN_START_TEXT_ARMENIAN.includes("Հետևես")) {
  console.error("FAIL CHECKIN_START_TEXT_ARMENIAN should use Հետևիր");
  process.exit(1);
}
if (!CHECKIN_START_TEXT.includes(CHECKIN_START_TEXT_RUSSIAN)) {
  console.error("FAIL CHECKIN_START_TEXT missing Russian");
  process.exit(1);
}

const first = resolveFamilyCheckinReplies(true);
const again = resolveFamilyCheckinReplies(false);
if (!first.sendCongratulations || first.userText !== "Вы записаны в базу семьи.") {
  console.error("FAIL resolveFamilyCheckinReplies new", first);
  process.exit(1);
}
if (again.sendCongratulations || again.userText !== "Вы уже в базе семьи — рады видеть снова!") {
  console.error("FAIL resolveFamilyCheckinReplies returning", again);
  process.exit(1);
}

console.log("OK broadcaster:selftest", {
  checkins: count,
  recipientsWithAdmin: recipients.length,
  broadcastId: bid,
  no: tallies.no,
});

await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
