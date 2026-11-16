import {
  CB_INVITE_ANNOUNCE_PAY_CHOICE,
  CB_INVITE_MEETING,
  CB_INVITE_SEND_FREE,
  CB_INVITE_SEND_PAID,
  CB_INVITE_USE_LAST_ANNOUNCE,
  cartelQuickInlineKeyboard,
  inviteMeetingStartKeyboard,
} from "../src/help/familyMenu.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const menu = cartelQuickInlineKeyboard();
const flat = JSON.stringify(menu.reply_markup);
assert(!flat.includes("Пригласить на встречу"), "no invite meeting button");
assert(flat.includes("Отправить анонс с оплатой / без оплаты"), "has pay/free announce");
assert(flat.includes("Анонсы всем"), "has audience all");
assert(flat.includes("Анонсы только создателю"), "has audience creator");

assert(CB_INVITE_ANNOUNCE_PAY_CHOICE === "tap_invite_announce_pay_choice", "pay choice cb");
assert(CB_INVITE_SEND_FREE === "tap_invite_send_free", "free cb");
assert(CB_INVITE_SEND_PAID === "tap_invite_send_paid", "paid cb");
assert(CB_INVITE_USE_LAST_ANNOUNCE === "tap_invite_use_last_announce", "use last cb");
assert(CB_INVITE_MEETING === "tap_invite_meeting", "legacy meeting cb kept");

const startKb = inviteMeetingStartKeyboard();
const startFlat = JSON.stringify(startKb.reply_markup);
assert(startFlat.includes(CB_INVITE_USE_LAST_ANNOUNCE), "last announce keeps pay mode");
assert(!startFlat.includes(CB_INVITE_ANNOUNCE_PAY_CHOICE), "must not re-open pay choice");

console.log("OK invite-menu-flow:selftest");
