import type { BroadcastResponseRow } from "../src/modules/broadcaster/broadcastStatsCsv.js";
import { packInviteStatsMessages } from "../src/modules/broadcaster/inviteStatsReport.js";
import {
  mergeInviteStatsResponses,
  selectInviteStatsBroadcasts,
  summarizeInviteStatsActivity,
} from "../src/modules/broadcaster/inviteStatsSelection.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const yesterday = "2026-09-07T18:00:00.000Z";
const today = "2026-09-08T12:00:00.000Z";

const oldRows: BroadcastResponseRow[] = [
  {
    broadcastId: "old",
    userId: 1,
    response: "yes",
    respondedAt: yesterday,
    confirmationSent: true,
    paymentPromptSent: false,
    paymentConfirmed: false,
  },
  {
    broadcastId: "old",
    userId: 2,
    response: "no",
    respondedAt: yesterday,
    confirmationSent: true,
    paymentPromptSent: false,
    paymentConfirmed: false,
  },
];

const activity = summarizeInviteStatsActivity(oldRows);
const picked = selectInviteStatsBroadcasts({
  latestId: "new-empty",
  history: [
    {
      broadcastId: "old",
      sentAt: yesterday,
      meetingDateYmd: "2026-09-10",
      audienceMode: "all",
      requiresPayment: false,
    },
    {
      broadcastId: "new-empty",
      sentAt: today,
      meetingDateYmd: "2026-09-10",
      audienceMode: "all",
      requiresPayment: false,
    },
  ],
  activity,
});
assert(picked.broadcastIds.includes("old"), "empty new send keeps yesterday's broadcast");
assert(picked.broadcastIds.includes("new-empty"), "same meeting keeps the new send too");

const noDate = selectInviteStatsBroadcasts({
  latestId: "today-test",
  history: [
    {
      broadcastId: "today-test",
      sentAt: today,
      meetingDateYmd: null,
      audienceMode: "creator_only",
      requiresPayment: false,
    },
  ],
  activity,
});
assert(noDate.broadcastIds.includes("old"), "test send does not hide yesterday's answers");
assert(!noDate.broadcastIds.includes("today-test"), "creator-only test is not the stats list");

const merged = mergeInviteStatsResponses([
  { ...oldRows[0]!, paymentConfirmed: true },
  {
    broadcastId: "again",
    userId: 1,
    response: "yes",
    respondedAt: today,
    confirmationSent: false,
    paymentPromptSent: false,
    paymentConfirmed: false,
  },
]);
assert(merged.length === 1 && merged[0]?.paymentConfirmed === true, "repeat yes keeps payment");

const long = packInviteStatsMessages(["заголовок", "• имя\n".repeat(400)], 200);
assert(long.length > 1, "long stats split into several messages");
assert(long.every((p) => p.length <= 240), "each part stays short");

console.log("OK invite-stats-selection:selftest");
