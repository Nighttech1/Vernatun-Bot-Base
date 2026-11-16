import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ensureBroadcastStatsCsv,
  getBroadcastResponse,
  getPollStatsForBroadcast,
  listPaidRespondersForBroadcast,
  listYesUnpaidRespondersForBroadcast,
  recordBroadcastResponse,
} from "../src/modules/broadcaster/broadcastStatsCsv.js";
import {
  formatNoAttendeesListHtml,
  formatPaidAttendeesListHtml,
  formatYesPendingPaymentListHtml,
} from "../src/modules/broadcaster/invitePollStatsFormat.js";
import {
  getLatestInviteBroadcastMeta,
  setLatestInviteBroadcastId,
} from "../src/modules/broadcaster/latestInviteBroadcast.js";
import {
  INVITE_PAYMENT_INSTRUCTIONS_TEXT,
  INVITE_PAID_DONE_BUTTON_TEXT,
  INVITE_YES_CONFIRM_TEXT,
  invitePaidDoneCallbackData,
  parseInvitePaidDoneBroadcastId,
} from "../src/modules/broadcaster/registerBroadcaster.constants.js";
import type { CheckinUser } from "../src/modules/broadcaster/usersCsv.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "invite-payment-"));
process.env.BROADCASTER_STATS_CSV = path.join(tmpRoot, "broadcast_stats.csv");
process.env.BROADCASTER_LATEST_BROADCAST = path.join(tmpRoot, "latest.json");
await ensureBroadcastStatsCsv();

assert(
  INVITE_PAYMENT_INSTRUCTIONS_TEXT.includes("400") &&
    INVITE_PAYMENT_INSTRUCTIONS_TEXT.includes("+79775570001") &&
    INVITE_PAYMENT_INSTRUCTIONS_TEXT.includes("ТБанк"),
  "payment instructions text",
);
assert(INVITE_PAID_DONE_BUTTON_TEXT === "Готово!", "done button");
assert(INVITE_YES_CONFIRM_TEXT.includes("Ждём тебя"), "yes confirm");

const cb = invitePaidDoneCallbackData("abc12");
assert(cb === "invite_paid:abc12", `callback data ${cb}`);
assert(parseInvitePaidDoneBroadcastId(cb) === "abc12", "parse callback");
assert(parseInvitePaidDoneBroadcastId("other") === null, "parse reject");

const bid = "paytest1";
await setLatestInviteBroadcastId(bid, {
  deliveredCount: 10,
  meetingDateYmd: "2026-12-01",
  requiresPayment: true,
});
const meta = await getLatestInviteBroadcastMeta();
assert(meta?.requiresPayment === true, "latest requiresPayment");
assert(meta?.broadcastId === bid, "latest id");

await recordBroadcastResponse(bid, 1, "no");
await recordBroadcastResponse(bid, 2, "yes", { paymentPromptSent: true });
await recordBroadcastResponse(bid, 3, "yes", {
  paymentPromptSent: true,
  paymentConfirmed: true,
  confirmationSent: true,
});
await recordBroadcastResponse(bid, 4, "yes", { paymentPromptSent: true });

const stats = await getPollStatsForBroadcast(bid);
assert(stats.no === 1, `no=${stats.no}`);
assert(stats.yes === 3, `yes=${stats.yes}`);
assert(stats.paid === 1, `paid=${stats.paid}`);
assert(stats.yesUnpaid === 2, `yesUnpaid=${stats.yesUnpaid}`);

const unpaid = await listYesUnpaidRespondersForBroadcast(bid);
const paid = await listPaidRespondersForBroadcast(bid);
assert(unpaid.map((r) => r.userId).sort().join(",") === "2,4", "unpaid ids");
assert(paid.map((r) => r.userId).join(",") === "3", "paid ids");

/** После «Готово» пользователь уходит из unpaid в paid. */
await recordBroadcastResponse(bid, 2, "yes", {
  paymentPromptSent: true,
  paymentConfirmed: true,
  confirmationSent: true,
});
const after = await getBroadcastResponse(bid, 2);
assert(after?.paymentConfirmed === true, "user2 paid");
const unpaid2 = await listYesUnpaidRespondersForBroadcast(bid);
const paid2 = await listPaidRespondersForBroadcast(bid);
assert(unpaid2.map((r) => r.userId).join(",") === "4", "only 4 unpaid");
assert(paid2.map((r) => r.userId).sort().join(",") === "2,3", "2 and 3 paid");

/** Повторный yes не должен сбрасывать оплату (баг статистики). */
await recordBroadcastResponse(bid, 2, "yes", {
  paymentPromptSent: true,
  paymentConfirmed: false,
  confirmationSent: false,
});
const sticky = await getBroadcastResponse(bid, 2);
assert(sticky?.paymentConfirmed === true, "paymentConfirmed sticky on yes");
assert(
  (await listPaidRespondersForBroadcast(bid)).some((r) => r.userId === 2),
  "still in paid list after sticky",
);
assert(
  !(await listYesUnpaidRespondersForBroadcast(bid)).some((r) => r.userId === 2),
  "not in unpaid after sticky",
);

const users = new Map<number, CheckinUser>([
  [1, { userId: 1, username: "nope", firstName: "Нет", joinedDate: "" }],
  [2, { userId: 2, username: "paid2", firstName: "Пэй", joinedDate: "" }],
  [3, { userId: 3, username: "paid3", firstName: "Ок", joinedDate: "" }],
  [4, { userId: 4, username: "wait", firstName: "Ждёт", joinedDate: "" }],
]);
const noHtml = formatNoAttendeesListHtml([{ userId: 1, respondedAt: "2026-01-01" }], users);
const pendingHtml = formatYesPendingPaymentListHtml(
  [{ userId: 4, respondedAt: "2026-01-02" }],
  users,
);
const paidHtml = formatPaidAttendeesListHtml(
  [
    { userId: 2, respondedAt: "2026-01-03" },
    { userId: 3, respondedAt: "2026-01-01" },
  ],
  users,
);
assert(noHtml.includes("@nope"), "no list");
assert(pendingHtml.includes("ждут оплату") && pendingHtml.includes("@wait"), "pending list");
assert(paidHtml.includes("уже оплатил") && paidHtml.includes("@paid2"), "paid list");
assert(paidHtml.indexOf("@paid2") < paidHtml.indexOf("@paid3"), "paid newest first");

/** Миграция старого CSV без колонок оплаты. */
const legacyPath = path.join(tmpRoot, "legacy_stats.csv");
await fs.writeFile(
  legacyPath,
  "broadcast_id,user_id,response,responded_at,confirmation_sent\nleg1,9,yes,2026-01-01,1\n",
  "utf8",
);
process.env.BROADCASTER_STATS_CSV = legacyPath;
await ensureBroadcastStatsCsv();
const legacy = await getBroadcastResponse("leg1", 9);
assert(legacy?.response === "yes" && legacy.paymentConfirmed === false, "legacy migrate read");
await recordBroadcastResponse("leg1", 9, "yes", { paymentConfirmed: true, confirmationSent: true });
const legacy2 = await getBroadcastResponse("leg1", 9);
assert(legacy2?.paymentConfirmed === true, "legacy migrate write");

console.log("OK invite-payment:selftest");
await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
