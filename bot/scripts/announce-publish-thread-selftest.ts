import { announceGroupSendExtra, gameThreadIdForChat, postThreadOptsForChat } from "../src/games/gameThreadRouting.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const env = {
  testChatId: "-1001",
  mainChatId: "-1002",
  mainGameThreadId: 2989,
  testGameThreadId: null,
  gameThreadId: null,
} as Parameters<typeof gameThreadIdForChat>[1];

assert(gameThreadIdForChat(env.mainChatId!, env) === 2989, "game thread set for main");

const mainExtra = announceGroupSendExtra(env.mainChatId!, env);
assert(mainExtra.message_thread_id === undefined, "announce must not use game thread on main chat");

const testExtra = announceGroupSendExtra(env.testChatId!, env);
assert(testExtra.message_thread_id === undefined, "announce must not use game thread on test chat");

/** Карточки слов публикуются тем же extra, что и анонсы — не postThreadOptsForChat. */
const vocabExtra = announceGroupSendExtra(env.mainChatId!, env);
const gameExtra = postThreadOptsForChat(env.mainChatId!, env);
assert(vocabExtra.message_thread_id === undefined, "vocab must not use game thread");
assert(gameExtra.message_thread_id === 2989, "games posts still use MAIN_GAME_THREAD_ID");

console.log("OK announce-publish-thread-selftest");
