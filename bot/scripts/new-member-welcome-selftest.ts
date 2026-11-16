import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context, Telegraf } from "telegraf";
import type { User } from "telegraf/types";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { WelcomeStateStore } from "../src/onboarding/welcomeState.js";
import { registerNewMemberWelcome, isActiveMembership } from "../src/onboarding/welcomeNewMembers.js";
import { loadNewMemberWelcomePhrases } from "../src/welcome/newMemberWelcomeMessages.js";
import { invalidateChatRoutingCache } from "../src/runtimeTracked.js";

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-welcome-"));
const phrases = loadNewMemberWelcomePhrases();
const joinedAt = 1_800_000_000;
const person = (id: number, extra = {}): User => ({ id, is_bot: false, first_name: `Гость ${id}`, ...extra });
type Handler = (ctx: Context, next: () => Promise<void>) => Promise<unknown>;

type Sent = { text: string; options?: unknown; chatId: number };
function fixture(label: string, options: { override?: string; failHtml?: "parse" | "network"; phrases?: string[] } = {}) {
  invalidateChatRoutingCache();
  const handlers = new Map<string, Handler>();
  const sent: Sent[] = [];
  let rankCalls = 0, nextCalls = 0, attempts = 0;
  const bot = { on: (kind: string, handler: Handler) => handlers.set(kind, handler), telegram: {} } as unknown as Telegraf;
  const prisma = { contentConfig: { findUnique: async () => ({ botListenMode: "both", newMemberWelcomeMessageOverride: options.override ?? null }) } } as unknown as PrismaClient;
  const env = { mainChatId: "-1001", testChatId: "-1002" } as EnvShape;
  registerNewMemberWelcome(bot, prisma, env, {
    stateFile: path.join(temporary, `${label}.json`),
    phraseLoader: () => options.phrases ?? phrases,
    randomIndex: maximum => maximum - 1,
    syncRank: async () => { rankCalls++; return { ok: true }; },
  });
  const context = (chatId: number, user: User, date: number, transport: "message" | "chat_member" = "message", oldStatus = "left", newStatus = "member") => {
    const ctx = {
      chat: { id: chatId, type: chatId > 0 ? "private" : "supergroup" },
      botInfo: { id: 999, username: "vernatunbot" },
      ...(transport === "message" ? { message: { message_id: 100, date, new_chat_members: [user] } } : {
        chatMember: { date, old_chat_member: { status: oldStatus, user }, new_chat_member: { status: newStatus, user } },
      }),
      reply: async (text: string, replyOptions?: unknown) => {
        attempts++;
        if (options.failHtml && replyOptions) {
          if (options.failHtml === "parse") throw { response: { error_code: 400, description: "Bad Request: can't parse entities" } };
          throw new Error("Request timeout after ambiguous server delivery");
        }
        sent.push({ text, options: replyOptions, chatId });
        return { message_id: attempts };
      },
    } as unknown as Context;
    return { ctx, fire: () => handlers.get(transport)!(ctx, async () => { nextCalls++; }) };
  };
  return { context, sent, metrics: () => ({ rankCalls, nextCalls, attempts }) };
}

try {
  assert.equal(phrases.length, 50, "Bundled recovery corpus must contain exactly50 unique greetings");
  assert.equal(new Set(phrases).size, 50);
  // The canonical file must be found even when an operator invokes from elsewhere.
  const initialCwd = process.cwd();
  process.chdir(temporary);
  try { assert.equal(loadNewMemberWelcomePhrases().length, 50); } finally { process.chdir(initialCwd); }

  const stateFile = path.join(temporary, "shuffle.json");
  const store = new WelcomeStateStore(stateFile, maximum => maximum - 1);
  const cycle: string[] = [];
  for (let index = 1; index <= 50; index++) cycle.push((await store.claim(-1001, index, joinedAt, phrases))!.phrase!);
  assert.equal(new Set(cycle).size, 50, "Every phrase appears once per shuffled cycle");
  const restarted = new WelcomeStateStore(stateFile, maximum => maximum - 1);
  assert.equal(await restarted.claim(-1001, 1, joinedAt + 1, phrases), null, "Restart must not forget a delivered/claimed join");
  const firstNext = (await restarted.claim(-1001, 51, joinedAt, phrases))!.phrase!;
  assert.notEqual(firstNext, cycle[49], "Cycle boundary must not immediately repeat the last phrase");
  const remaining = new WelcomeStateStore(stateFile);
  assert.equal((await remaining.claim(-1001, 52, joinedAt, phrases))!.phrase, phrases[1], "Restart preserves the remaining bag");
  const concurrent = await Promise.all([remaining.claim(-1001, 53, joinedAt, phrases), remaining.claim(-1001, 53, joinedAt + 1, phrases)]);
  assert.equal(concurrent.filter(Boolean).length, 1, "Concurrent duplicate updates have only one claim");
  assert.ok(await remaining.claim(-1001, 1, joinedAt + 120, phrases), "A genuine later rejoin can be welcomed again");

  const normal = fixture("normal", { phrases: ["Привет!\nЗдесь <тепло> & спокойно.", "Рады тебе!"] });
  const guest = person(200, { first_name: '<b>Маша</b> & "друг"', last_name: undefined });
  await normal.context(-1001, guest, joinedAt).fire();
  assert.equal(normal.sent.length, 1);
  assert.ok(normal.sent[0]!.text.includes('&lt;b&gt;Маша&lt;/b&gt; &amp; "друг"'));
  assert.ok(normal.sent[0]!.text.includes("Привет!\nЗдесь &lt;тепло&gt; &amp; спокойно."));
  assert.equal(normal.sent[0]!.text.includes("<br"), false, "Telegram HTML uses literal newlines");
  await normal.context(-1001, guest, joinedAt).fire();
  await normal.context(-1001, guest, joinedAt + 1, "chat_member").fire();
  assert.equal(normal.sent.length, 1, "Both join transports share duplicate suppression");
  await normal.context(-1001, guest, joinedAt + 2, "chat_member", "member", "administrator").fire();
  await normal.context(-1001, person(201, { is_bot: true }), joinedAt).fire();
  await normal.context(-1001, person(999), joinedAt).fire();
  await normal.context(-1002, person(202), joinedAt).fire();
  await normal.context(-777, person(203), joinedAt).fire();
  await normal.context(55, person(204), joinedAt).fire();
  assert.equal(normal.sent.length, 1, "Bots/self/non-club/private events do not welcome");
  assert.equal(normal.metrics().nextCalls, 9, "Every handler preserves following middleware");
  assert.equal(normal.metrics().rankCalls, 1);
  await normal.context(-1001, person(205), joinedAt, "chat_member").fire();
  assert.equal(normal.sent.length, 2, "A join supplied only through chat_member is welcomed");
  assert.equal(normal.metrics().rankCalls, 1, "chat_member rank sync remains owned by the existing next handler");

  const override = fixture("override", { override: "<b>Знакомимся!</b>\n{mention}", failHtml: "parse" });
  await override.context(-1001, guest, joinedAt).fire();
  assert.equal(override.metrics().attempts, 2, "Explicit HTML rejection can retry as plain text");
  assert.equal(override.sent[0]!.text, 'Знакомимся!\n<b>Маша</b> & "друг"', "Plain fallback preserves literal untrusted display name");
  assert.equal(override.sent[0]!.options, undefined);

  const ambiguous = fixture("ambiguous", { failHtml: "network" });
  await ambiguous.context(-1001, person(300), joinedAt).fire();
  await ambiguous.context(-1001, person(300), joinedAt + 1, "chat_member").fire();
  assert.equal(ambiguous.metrics().attempts, 1, "Ambiguous delivery never triggers automatic duplicate send");
  assert.equal(ambiguous.metrics().rankCalls, 0);

  const corrupt = path.join(temporary, "corrupt.json");
  await fs.writeFile(corrupt, "{invalid");
  await assert.rejects(new WelcomeStateStore(corrupt).claim(-1001, 800, joinedAt, phrases));
  assert.equal(await fs.readFile(corrupt, "utf8"), "{invalid", "Corrupt state must fail closed, not reset dedup");
  assert.equal(isActiveMembership({ status: "restricted", is_member: false } as never), false);
  assert.equal(isActiveMembership({ status: "restricted", is_member: true } as never), true);
  console.log("OK new-member-welcome-selftest:50 retained/extended phrases, canonical loader, persistent shuffle/restart/dedup, both join transports, main-only/bot/private filters, escaped names/newlines, custom override preservation, safe HTML-only fallback, corrupt-state fail-closed; mocked transport only");
} finally {
  await fs.rm(temporary, { recursive: true, force: true });
}
