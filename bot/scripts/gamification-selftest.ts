/**
 * Офлайн-проверка серии UTC, множителя и порога уникальных символов для драм (ч.10).
 */
import assert from "node:assert/strict";
import { computeStreakAdvance, streakXpMultiplier } from "../src/gamification/streak.ts";
import { qualifiesForMessageXp } from "../src/gamification/messageXp.ts";

const atUtcNoon = (isoDate: string) => new Date(`${isoDate}T12:00:00.000Z`);

function main(): void {
  const jan5 = atUtcNoon("2025-01-05");
  let r = computeStreakAdvance(null, 0, jan5);
  assert.equal(r.streak, 1);

  r = computeStreakAdvance(jan5, 3, jan5);
  assert.equal(r.streak, 3);

  const jan4 = atUtcNoon("2025-01-04");
  r = computeStreakAdvance(jan4, 3, jan5);
  assert.equal(r.streak, 4);

  const jan2 = atUtcNoon("2025-01-02");
  r = computeStreakAdvance(jan2, 5, jan5);
  assert.equal(r.streak, 1);

  assert.equal(streakXpMultiplier(1), 1);
  assert.ok(streakXpMultiplier(10) > streakXpMultiplier(2));

  assert.ok(qualifiesForMessageXp("Привет всем, как дела у клуба?"));
  assert.ok(qualifiesForMessageXp("abcdefg"));
  assert.ok(!qualifiesForMessageXp("Привет"));
  assert.ok(!qualifiesForMessageXp("short"));
  assert.ok(!qualifiesForMessageXp("/me"));
  assert.ok(!qualifiesForMessageXp("spam spam spam spam spam spam"));
  assert.ok(!qualifiesForMessageXp("aaaaaaa"));

  console.log("OK gamification-selftest");
}

main();
