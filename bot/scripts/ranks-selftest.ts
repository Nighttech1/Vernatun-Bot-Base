/**
 * Офлайн-проверка таблицы званий и прогресса (ч.12).
 */
import assert from "node:assert/strict";
import {
  formatProgressBar,
  rankProgressFraction,
  rankRowForDrams,
  rankTierFromDrams,
  RANKS,
  TELEGRAM_ADMIN_CUSTOM_TITLE_MAX,
  telegramRankBadgeFromTitle,
} from "../src/gamification/ranks.ts";

function main(): void {
  assert.equal(RANKS.length, 30);
  assert.equal(rankTierFromDrams(0), 1);
  assert.equal(rankTierFromDrams(99), 1);
  assert.equal(rankTierFromDrams(100), 2);
  assert.equal(rankTierFromDrams(1_000_000), 30);
  assert.equal(rankTierFromDrams(10_000_000), 30);

  const r0 = rankRowForDrams(0);
  assert.equal(r0.tier, 1);
  const b0 = telegramRankBadgeFromTitle(r0.title);
  assert.ok(b0.length > 0);
  assert.ok([...b0].length <= TELEGRAM_ADMIN_CUSTOM_TITLE_MAX, `tier ${r0.tier} badge too long`);

  for (const r of RANKS) {
    const plain = r.title.replace(/\p{Extended_Pictographic}/gu, "").trim();
    const badge = telegramRankBadgeFromTitle(r.title);
    assert.ok(badge.length > 0, `tier ${r.tier} empty badge`);
    assert.ok([...badge].length <= TELEGRAM_ADMIN_CUSTOM_TITLE_MAX, `tier ${r.tier} badge too long`);
    assert.equal(badge, plain, `tier ${r.tier}: звание должно целиком помещаться в лимит Telegram`);
  }

  const mid = rankProgressFraction(150);
  assert.equal(mid.current.tier, 2);
  assert.ok(mid.next != null);
  assert.ok(mid.fraction > 0 && mid.fraction < 1);

  const top = rankProgressFraction(1_000_000);
  assert.equal(top.next, null);
  assert.equal(top.fraction, 1);

  assert.ok(formatProgressBar(0.5).includes("50%"));

  console.log("OK ranks-selftest");
}

main();
