import {
  formatNoAttendeesListHtml,
  formatYesAttendeesListHtml,
  sortRespondersNewestFirst,
} from "../src/modules/broadcaster/invitePollStatsFormat.js";
import type { CheckinUser } from "../src/modules/broadcaster/usersCsv.js";
import {
  listRespondersForBroadcast,
  listYesUserIdsForBroadcast,
  recordBroadcastResponse,
  ensureBroadcastStatsCsv,
} from "../src/modules/broadcaster/broadcastStatsCsv.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "invite-poll-list-"));
process.env.BROADCASTER_STATS_CSV = path.join(tmpRoot, "broadcast_stats.csv");
process.env.BROADCASTER_STATS_JOURNAL = path.join(tmpRoot, "broadcast_stats.journal.jsonl");
await ensureBroadcastStatsCsv();

const bid = "listtest1";
await recordBroadcastResponse(bid, 100, "yes");
await new Promise((r) => setTimeout(r, 15));
await recordBroadcastResponse(bid, 200, "no");
await new Promise((r) => setTimeout(r, 15));
await recordBroadcastResponse(bid, 300, "yes");
await new Promise((r) => setTimeout(r, 15));
await recordBroadcastResponse(bid, 400, "no");

const yesIds = await listYesUserIdsForBroadcast(bid);
assert(yesIds.length === 2 && yesIds.includes(100) && yesIds.includes(300), `yes ids ${yesIds}`);

const yesResponders = await listRespondersForBroadcast(bid, "yes");
const noResponders = await listRespondersForBroadcast(bid, "no");
assert(yesResponders.length === 2, "yes responders");
assert(noResponders.length === 2, "no responders");

const users = new Map<number, CheckinUser>([
  [100, { userId: 100, username: "anna", firstName: "Анна", joinedDate: "" }],
  [200, { userId: 200, username: "no_user", firstName: "Нет", joinedDate: "" }],
  [300, { userId: 300, username: "", firstName: "Борис", joinedDate: "" }],
  [400, { userId: 400, username: "skip", firstName: "Скип", joinedDate: "" }],
]);

const yesHtml = formatYesAttendeesListHtml(yesResponders, users);
assert(yesHtml.includes("@anna"), "list has @anna");
assert(yesHtml.includes("Борис"), "list has Boris");
assert(yesHtml.indexOf("Борис") < yesHtml.indexOf("@anna"), "newest yes (300) before older (100)");
assert(!yesHtml.includes("id 100"), "known user not as raw id");
assert(formatYesAttendeesListHtml([], users).includes("Пока никто"), "empty yes list");

const noHtml = formatNoAttendeesListHtml(noResponders, users);
assert(noHtml.includes("@skip"), "no list has @skip");
assert(noHtml.includes("@no_user"), "no list has @no_user");
assert(noHtml.indexOf("@skip") < noHtml.indexOf("@no_user"), "newest no (400) before older (200)");
assert(formatNoAttendeesListHtml([], users).includes("Пока никто"), "empty no list");

const sorted = sortRespondersNewestFirst([
  { userId: 1, respondedAt: "2024-01-01T00:00:00.000Z" },
  { userId: 2, respondedAt: "2026-06-01T12:00:00.000Z" },
  { userId: 3, respondedAt: "" },
]);
assert(sorted[0]?.userId === 2 && sorted[2]?.userId === 3, "sortRespondersNewestFirst");

const raceBid = "race1";
await Promise.all(
  Array.from({ length: 12 }, (_, i) => recordBroadcastResponse(raceBid, 5000 + i, i % 2 === 0 ? "yes" : "no")),
);
const racedYes = await listRespondersForBroadcast(raceBid, "yes");
const racedNo = await listRespondersForBroadcast(raceBid, "no");
assert(racedYes.length + racedNo.length === 12, `concurrent answers kept ${racedYes.length}+${racedNo.length}`);

console.log("OK invite-poll-list:selftest");

await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
