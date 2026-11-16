/**
 * Локальные проверки «Картель» / парсинга id (без Telegram и БД).
 */
import assert from "node:assert/strict";
import {
  parseCartelIdsFromJson,
  parseTelegramUserIdsFromCommandMessage,
  removeIdsFromCartelList,
} from "../src/admin/cartelAuth.js";

function testParseIdsFromCommand(): void {
  assert.deepEqual(parseTelegramUserIdsFromCommandMessage("/cartel_add 1, 2 3", "cartel_add"), [1, 2, 3]);
  assert.deepEqual(parseTelegramUserIdsFromCommandMessage("/cartel_add", "cartel_add"), []);
  assert.deepEqual(parseTelegramUserIdsFromCommandMessage("/cartel_add 12abc", "cartel_add"), []);
}

function testParseCartelJson(): void {
  assert.deepEqual(parseCartelIdsFromJson([]), []);
  assert.deepEqual(parseCartelIdsFromJson(null), []);
  assert.deepEqual(parseCartelIdsFromJson([1, 2, 2, 3]), [1, 2, 3]);
  assert.deepEqual(parseCartelIdsFromJson(["10", "20"]), [10, 20]);
  assert.deepEqual(parseCartelIdsFromJson([BigInt(5)]), [5]);
}

function testRemoveCartelIds(): void {
  const { next, removed } = removeIdsFromCartelList([10, 20, 30], [20, 99]);
  assert.deepEqual(removed, [20]);
  assert.deepEqual(next, [10, 30]);
  assert.deepEqual(parseTelegramUserIdsFromCommandMessage("/cartel_del 111, 222", "cartel_del"), [111, 222]);
}

void (function main() {
  testParseIdsFromCommand();
  testParseCartelJson();
  testRemoveCartelIds();
  console.log("cartel-selftest: OK");
  process.exit(0);
})();
