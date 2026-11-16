/**
 * Проверка resolveBroadcastTargets / resolveBroadcastChatId без .env и без сети.
 */
import { resolveBroadcastChatId, resolveBroadcastTargets } from "../src/content/targetChat.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error("FAIL:", msg);
    process.exit(1);
  }
}

const testId = "-1001";
const mainId = "-1002";

const tsDevAutoMain = resolveBroadcastTargets({
  nodeEnv: "development",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "auto",
});
assert(tsDevAutoMain.length === 2, "dev+auto+MAIN → два чата (тест и основной)");
assert(tsDevAutoMain[0]!.chatId === testId, "dev+auto: первый — тест");
assert(tsDevAutoMain[1]!.chatId === mainId, "dev+auto: второй — основной");

const rDevAuto = resolveBroadcastChatId({
  nodeEnv: "development",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "auto",
});
assert(rDevAuto?.chatId === mainId, "resolveBroadcastChatId при двух целях отдаёт основной");

const tsDevAutoNoMain = resolveBroadcastTargets({
  nodeEnv: "development",
  testChatId: testId,
  mainChatId: "",
  broadcastChatMode: "auto",
});
assert(tsDevAutoNoMain.length === 1 && tsDevAutoNoMain[0]!.chatId === testId, "dev+auto без MAIN → только тест");

const rMainForced = resolveBroadcastChatId({
  nodeEnv: "development",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "main",
});
assert(rMainForced?.chatId === mainId, "main mode → main despite dev");

const rMainEmpty = resolveBroadcastChatId({
  nodeEnv: "development",
  testChatId: testId,
  mainChatId: "",
  broadcastChatMode: "main",
});
assert(rMainEmpty == null, "main mode without MAIN → null");

const rProdAuto = resolveBroadcastChatId({
  nodeEnv: "production",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "auto",
});
assert(rProdAuto?.chatId === mainId, "prod+auto → main");

const tsBoth = resolveBroadcastTargets({
  nodeEnv: "production",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "both",
});
assert(tsBoth.length === 2, "both → два чата");
assert(tsBoth.some((t) => t.chatId === testId) && tsBoth.some((t) => t.chatId === mainId), "both содержит тест и основной");

const rTestForced = resolveBroadcastChatId({
  nodeEnv: "production",
  testChatId: testId,
  mainChatId: mainId,
  broadcastChatMode: "test",
});
assert(rTestForced?.chatId === testId, "test mode → test despite prod");

console.log("OK broadcast-routing-selftest");
