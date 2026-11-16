import {
  announceDestinationsConfigured,
  resolveAnnouncePublishDestinations,
  resolveChannelOnlyDestination,
} from "../src/modules/shared/publishTargets.js";

function assert(cond: boolean, msg: string): void {
  if (!cond) {
    console.error(`FAIL: ${msg}`);
    process.exit(1);
  }
}

const env = {
  nodeEnv: "development",
  testChatId: "-1001",
  mainChatId: "-1002",
  broadcastChatMode: "auto" as const,
  telegramChannelId: "@mosarmclub",
} as Parameters<typeof resolveAnnouncePublishDestinations>[0];

const both = resolveAnnouncePublishDestinations(env, "both");
assert(both.chats.length === 1 && both.chats[0]!.chatId === env.mainChatId, "both → только основной чат");
assert(both.channelId === "@mosarmclub", "both → канал из env");
assert(announceDestinationsConfigured(both), "both configured");

const all = resolveAnnouncePublishDestinations(env, "all");
assert(all.chats.length === 2, "all → тест и основной");
assert(
  all.chats.some((c) => c.chatId === env.testChatId) && all.chats.some((c) => c.chatId === env.mainChatId),
  "all contains test and main",
);
assert(all.channelId === "@mosarmclub", "all → канал");

const testOnly = resolveAnnouncePublishDestinations(env, "test_only");
assert(testOnly.chats.length === 1 && testOnly.chats[0]!.chatId === env.testChatId, "test_only");

const noMain = resolveAnnouncePublishDestinations(
  { ...env, mainChatId: "" },
  "both",
);
assert(noMain.chats.length >= 1, "both без MAIN → fallback broadcast");

const only = resolveChannelOnlyDestination(env);
assert(only.chats.length === 0 && only.channelId === "@mosarmclub", "channel-only destination");

console.log("OK announce-publish-targets-selftest");
