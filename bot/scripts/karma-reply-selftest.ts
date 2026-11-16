/**
 * Офлайн-проверка фраз благодарности (ч.11) и констант бонусов.
 */
import assert from "node:assert/strict";
import {
  messageHasThanksPhrase,
  THANKS_KARMA_BONUS,
  THANKS_KARMA_MAX_PER_PAIR_PER_UTC_DAY,
} from "../src/gamification/replyThanks.ts";
import { REPLY_XP_BONUS } from "../src/gamification/xpGrant.ts";

function main(): void {
  assert.equal(REPLY_XP_BONUS, 10);
  assert.equal(THANKS_KARMA_BONUS, 20);
  assert.ok(THANKS_KARMA_MAX_PER_PAIR_PER_UTC_DAY >= 1);

  assert.ok(messageHasThanksPhrase("Спасибо за помощь!"));
  assert.ok(messageHasThanksPhrase("большое мерси!"));
  assert.ok(messageHasThanksPhrase("thanks merci"));
  assert.ok(messageHasThanksPhrase("шноракалютюн"));
  assert.ok(messageHasThanksPhrase("շնորհակալություն"));
  assert.ok(messageHasThanksPhrase("շնորակալություն"));
  assert.ok(!messageHasThanksPhrase("просто текст без благодарности"));
  assert.ok(!messageHasThanksPhrase(""));

  console.log("OK karma-reply:selftest");
}

main();
