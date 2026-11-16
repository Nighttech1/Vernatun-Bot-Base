import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { removeIdsFromCartelList } from "../src/admin/cartelAuth.js";
import {
  evaluatePrivateGuestGate,
  GUEST_PRIVATE_ACCESS_DENIED,
} from "../src/modules/broadcaster/guestAccess.js";
import {
  hasGuestPrivateIntro,
  markGuestPrivateIntro,
  resetGuestPrivateIntroCacheForTests,
} from "../src/modules/broadcaster/guestPrivateIntro.js";
import { CB_JOIN_FAMILY } from "../src/help/familyMenu.js";

function deny(input: Parameters<typeof evaluatePrivateGuestGate>[0]): void {
  assert.equal(evaluatePrivateGuestGate(input), "deny");
}

function pass(input: Parameters<typeof evaluatePrivateGuestGate>[0]): void {
  assert.equal(evaluatePrivateGuestGate(input), "pass");
}

assert.equal(GUEST_PRIVATE_ACCESS_DENIED, "Доступ к моим функциям только у Картеля");

pass({ chatType: "private", isCartel: false, hasPollAnswer: false, hasMessage: true, messageText: "/start" });
deny({ chatType: "private", isCartel: false, hasPollAnswer: false, hasMessage: true, messageText: "/help" });
pass({ chatType: "private", isCartel: false, hasPollAnswer: false, callbackData: CB_JOIN_FAMILY, hasMessage: false });

const removed = removeIdsFromCartelList([1, 2, 3], [2, 9]);
assert.deepEqual(removed.removed, [2]);
assert.deepEqual(removed.next, [1, 3]);

void (async () => {
  const tmpIntro = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "guest-intro-")), "seen.json");
  process.env.GUEST_PRIVATE_INTRO_SEEN = tmpIntro;
  resetGuestPrivateIntroCacheForTests();

  assert.equal(await hasGuestPrivateIntro(42), false);
  await markGuestPrivateIntro(42);
  resetGuestPrivateIntroCacheForTests();
  assert.equal(await hasGuestPrivateIntro(42), true);

  await fs.rm(path.dirname(tmpIntro), { recursive: true, force: true }).catch(() => {});

  console.log("OK private-guest-gate:selftest");
})();
