import assert from "node:assert/strict";
import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { buildHelpMessages, registerHelpCommand } from "../src/help/registerHelpCommand.js";
import { registerStatsCommand } from "../src/gamification/statsCommand.js";
import { registerTopCommand } from "../src/gamification/topCommand.js";

// Invoke actual registered handlers with an entirely local Telegram transport.
// Do not import index.ts: it starts polling, schedulers and live DB work.
type Handler = (ctx: ReturnType<typeof context>) => Promise<unknown>;
const handlers = new Map<string, Handler>();
const bot = { command: (names: string | string[], handler: Handler) => {
  for (const name of Array.isArray(names) ? names : [names]) handlers.set(name, handler);
} } as unknown as Telegraf;
const env = { botCreatorTelegramUserId: 100, contentModerationTelegramUserId: null, cartelTelegramUserIdsFromEnv: [], testChatId: "-1001", mainChatId: "-1002", nodeEnv: "production" } as unknown as EnvShape;
let queries = 0;
let user: Record<string, unknown> | null = null;
const prisma = { contentConfig: { findUnique: async () => ({ cartelAdminTgIdsJson: [], botListenMode: "main_only" }) }, user: {
  findUnique: async () => { queries++; return user; },
  findMany: async () => { queries++; return []; },
} } as unknown as PrismaClient;
registerHelpCommand(bot, prisma, env);
registerStatsCommand(bot, prisma, env);
registerTopCommand(bot, prisma, env);

function context(uid: number, type: "private" | "supergroup" = "private", chatId = uid) {
  const replies: string[] = [];
  return { from: { id: uid, is_bot: false, first_name: "Участник" }, chat: { id: chatId, type }, replies,
    reply: async (text: string) => { replies.push(text); return { message_id: replies.length }; } };
}

const outsider = context(200);
await handlers.get("help")!(outsider);
assert.equal(outsider.replies.length, 1);
assert.ok(!outsider.replies[0].includes("/cartel_set"), "Guests must not receive privileged help");
const creator = context(100);
await handlers.get("commands")!(creator);
assert.ok(creator.replies.join("\n").includes("/cartel_set"));
assert.ok(creator.replies.every(text => text.length <= 4096), "Actual help replies must fit Telegram limit");
const group = context(100, "supergroup", -1002);
await handlers.get("help")!(group);
assert.equal(group.replies.length, 1);
assert.ok(!group.replies[0].includes("/cartel_set"), "Group help must not spill privileged command manual");

const missing = context(100);
await handlers.get("stats")!(missing);
assert.ok(missing.replies[0].includes("Профиль ещё не создан"));
user = { tgId: 100n, displayName: "Создатель", xp: 125, karma: 20 };
const profile = context(100);
await handlers.get("stats")!(profile);
assert.ok(profile.replies[0].includes("Драмы: 125"));
assert.ok(profile.replies[0].includes("Уровень:"));
const emptyTop = context(100);
await handlers.get("top")!(emptyTop);
assert.ok(emptyTop.replies[0].includes("пока никого в базе"), "A fresh DB must get useful empty leaderboard state");
const before = queries;
const untracked = context(100, "supergroup", -1009);
await handlers.get("stats")!(untracked);
await handlers.get("top")!(untracked);
assert.equal(queries, before, "Untracked groups must not query/send profile data");

const help = buildHelpMessages().join("\n");
assert.ok(help.includes("/topics_fill"), "Help must expose the new topic planner");
assert.ok(help.includes("/topic_set"), "Help must explain direct topic correction");
assert.match(help, /20\s+коротких\s+открытых\s+вопрос/iu, "Help must describe short discussion questions");
assert.ok(help.includes("/meeting_questions"), "Help must expose explicit manual questions");
assert.ok(help.includes("автоматически отправляет проверенные вопросы только в чат администраторов"), "Help must distinguish private drafts from automatic admin chat questions");
assert.ok(help.includes("Арт-директор"), "Help must describe the real approval gate");
assert.ok(!help.includes("без номера — **случайный** фон"), "Active help must not promise the retired blank background pipeline");
console.log("OK bot-command-audit-selftest: actual help/stats/top handlers, creator/guest/group boundaries, fresh-DB empty states, untracked-chat isolation and current announcement/topic documentation; no live Telegram/DB");
