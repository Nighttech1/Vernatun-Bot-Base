import { applyListenModeToTargets, resolveBroadcastTargets } from "../src/content/targetChat.ts";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

function main(): void {
  const env = {
    nodeEnv: "development",
    testChatId: "-1001",
    mainChatId: "-1002",
    broadcastChatMode: "both" as const,
  };
  const base = resolveBroadcastTargets(env);
  assert(base.length === 2, "both mode returns two targets");

  const onlyTest = applyListenModeToTargets(base, env, "test_only");
  assert(onlyTest.length === 1 && onlyTest[0]?.chatId === env.testChatId, "test_only filters to test");

  const onlyMain = applyListenModeToTargets(base, env, "main_only");
  assert(onlyMain.length === 1 && onlyMain[0]?.chatId === env.mainChatId, "main_only filters to main");

  const both = applyListenModeToTargets(base, env, "both");
  assert(both.length === 2, "both keeps both targets");

  const all = applyListenModeToTargets(base, env, "all");
  assert(all.length === 2, "all keeps both targets for quizzes/rss");

  console.log("OK bot-listen-routing-selftest");
}

main();
