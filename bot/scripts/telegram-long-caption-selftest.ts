import {
  PHOTO_CAPTION_OVERFLOW_HINT,
  TELEGRAM_PHOTO_CAPTION_MAX,
  chunkTelegramText,
  planPhotoWithText,
} from "../src/modules/shared/telegramLongCaption.js";
import { buildPersonalInviteCaption } from "../src/modules/broadcaster/inviteCaption.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const short = "короткий текст анонса";
const shortPlan = planPhotoWithText(short);
assert(shortPlan.mode === "caption", "short → caption mode");
if (shortPlan.mode === "caption") {
  assert(shortPlan.caption === short, "short caption intact");
}

const longBody = "Ж".repeat(TELEGRAM_PHOTO_CAPTION_MAX + 50);
const longPlan = planPhotoWithText(longBody);
assert(longPlan.mode === "split", "long → split mode");
if (longPlan.mode === "split") {
  assert(longPlan.photoCaption === PHOTO_CAPTION_OVERFLOW_HINT, "overflow hint");
  assert(longPlan.bodyParts.join("") === longBody, "split must not truncate body");
  assert(longPlan.bodyParts.every((p) => p.length <= 4096), "parts ≤ 4096");
}

const custom = planPhotoWithText(longBody, { overflowPhotoCaption: "короткая подпись" });
assert(custom.mode === "split" && custom.photoCaption === "короткая подпись", "custom overflow caption");

const huge = "А".repeat(5000);
const chunks = chunkTelegramText(huge);
assert(chunks.length === 2, `5000 chars → 2 chunks, got ${chunks.length}`);
assert(chunks.join("") === huge, "chunk join restores");

const invite = buildPersonalInviteCaption(
  { userId: 1, username: "testuser", firstName: "Test" },
  "Б".repeat(2000),
);
assert(invite.length > 1024, "invite caption must keep full announce (no 1024 slice)");
assert(invite.includes("Б".repeat(2000)), "full announce present in invite caption");
assert(!invite.endsWith("…") || invite.includes("Б".repeat(2000)), "no silent truncate");

console.log("OK telegram-long-caption:selftest", {
  shortMode: shortPlan.mode,
  longMode: longPlan.mode,
  inviteLen: invite.length,
});
