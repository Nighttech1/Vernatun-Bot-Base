/**
 * Локальная проверка: в личке не пробрасываем message_thread_id / direct_messages_topic_id.
 */
import assert from "node:assert/strict";
import {
  isPrivateUserChatId,
  stripMessageThreadId,
} from "../src/telegram/privateChatFlatMode.js";

function run(): void {
  assert.deepEqual(stripMessageThreadId(undefined), {});
  assert.deepEqual(stripMessageThreadId({ parse_mode: "HTML" }), { parse_mode: "HTML" });
  assert.deepEqual(stripMessageThreadId({ message_thread_id: 42, direct_messages_topic_id: 7 }), {});

  assert.ok(isPrivateUserChatId(123456789));
  assert.ok(!isPrivateUserChatId(-1001234567890));

  console.log("private-chat-flat-selftest: OK");
}

run();
