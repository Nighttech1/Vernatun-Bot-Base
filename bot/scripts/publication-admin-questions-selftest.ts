/** Independent actual approval regression. No real model, Telegram or database. */
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import sharp from "sharp";
import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { DATA_DIR } from "../src/modules/shared/paths.js";
import { registerPreflightPoster, runAnnounceDraftPipeline } from "../src/modules/preflightPoster/registerPreflightPoster.js";

const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-admin-questions-"));
const keys = ["ANNOUNCE_IMAGE_PROVIDER", "VERNATUN_ANNOUNCE_QUEUE_DIR", "BROADCASTER_LAST_ANNOUNCE_META", "BROADCASTER_LAST_ANNOUNCE_IMAGE"] as const;
const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
const originalMkdir = fs.mkdir, originalWriteFile = fs.writeFile;
let forbiddenDataWrites = 0;
const checkWrite = (target: unknown) => {
  if (typeof target !== "string") return;
  const actual = path.resolve(target), data = path.resolve(DATA_DIR);
  if (actual === data || actual.startsWith(data + path.sep)) {
    forbiddenDataWrites++;
    throw new Error("Fixture forbids production DATA_DIR writes");
  }
};
try {
  for (const child of ["queue", "results"]) await fs.mkdir(path.join(directory, child));
  await fs.writeFile(path.join(directory, "worker-status.json"), JSON.stringify({ version: 1, ready: true, updatedAt: Date.now() }));
  process.env.ANNOUNCE_IMAGE_PROVIDER = "codex-subscription";
  process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = directory;
  process.env.BROADCASTER_LAST_ANNOUNCE_META = path.join(directory, "archive.json");
  process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = path.join(directory, "archive.png");
  Object.assign(fs, {
    mkdir: (...args: Parameters<typeof fs.mkdir>) => { checkWrite(args[0]); return Reflect.apply(originalMkdir, fs, args); },
    writeFile: (...args: Parameters<typeof fs.writeFile>) => { checkWrite(args[0]); return Reflect.apply(originalWriteFile, fs, args); },
  });
  const owner = 900_001;
  const commands = new Map<string, (ctx: unknown) => Promise<void>>();
  const actions = new Map<string, (ctx: unknown) => Promise<void>>();
  const sentTexts: { id: unknown; text: string }[] = [], photos: { id: unknown; messageId: number; preview: boolean }[] = [];
  let nextId = 0;
  const telegram = {
    sendMessage: async (id: unknown, text: string) => { sentTexts.push({ id, text }); return { message_id: ++nextId }; },
    sendPhoto: async (id: unknown, _photo: unknown, extra: { reply_markup?: unknown }) => {
      const messageId = ++nextId; photos.push({ id, messageId, preview: !!extra.reply_markup }); return { message_id: messageId };
    },
    editMessageText: async () => true,
    editMessageReplyMarkup: async () => true,
  };
  const bot = { telegram, command: (name: string, fn: (ctx: unknown) => Promise<void>) => commands.set(name, fn), action: (name: string, fn: (ctx: unknown) => Promise<void>) => actions.set(name, fn) } as unknown as Telegraf;
  const prisma = { contentConfig: { findUnique: async () => null } } as unknown as PrismaClient;
  const env = { botCreatorTelegramUserId:owner, testChatId: "", mainChatId: "-1001234567890", telegramChannelId: "offline-public-target", cartelTelegramUserIdsFromEnv: [owner] } as unknown as EnvShape;
  const stateDir = path.join(directory, "discussion-state");
  registerPreflightPoster(bot, prisma, env, {}, { stateDir, readFocus:async()=>"Личные истории", pollMs: 5, timeoutMs: 3000 });
  const fields = { title: "Комфорт против развития", subtitle: "", post_text: "Обсудим привычки и новые возможности.", date: "10.11.26", time: "20:00", location: "Клуб", footer: "" };
  const image = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "white" } }).png().toBuffer();
  const take = async (kind: string) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      for (const name of await fs.readdir(path.join(directory, "queue"))) {
        if (!name.endsWith(".json")) continue;
        const job = JSON.parse(await fs.readFile(path.join(directory, "queue", name), "utf8"));
        if (job.kind === kind) return { name, job };
      }
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw new Error(`Missing mocked ${kind} job`);
  };
  assert.deepEqual(await runAnnounceDraftPipeline(bot, prisma, owner, {}, env, "Тема: Комфорт против развития\nДата: 10.11.26\nВремя: 20:00\nМесто: Клуб"), { ok: true, pending: true });
  const generation = await take("generation");
  await fs.writeFile(path.join(directory, "results", `${generation.job.id}.photo.png`), image);
  await fs.writeFile(path.join(directory, "results", `${generation.job.id}.json`), JSON.stringify({ version: 1, id: generation.job.id, ok: true, builtInImageGeneration: true, photoFile: `${generation.job.id}.photo.png`, fields }));
  await fs.unlink(path.join(directory, "queue", generation.name));
  const review = await take("art-director-review");
  await fs.writeFile(path.join(directory, "results", `${review.job.id}.json`), JSON.stringify({ version: 1, id: review.job.id, ok: true, sourceJobId: review.job.sourceJobId, review: { verdict: "approve", remarks: [] } }));
  await fs.unlink(path.join(directory, "queue", review.name));
  for (let attempt = 0; attempt < 300 && !photos.some(photo => photo.preview); attempt++) await new Promise(resolve => setTimeout(resolve, 10));
  const preview = photos.find(photo => photo.preview);
  assert.ok(preview);
  const replies: string[] = [];
  assert.equal((await fs.readdir(path.join(directory, "queue"))).length, 0, "Preview queues no questions");
  const approve = () => actions.get("pf_ann_ok")!({
    from: { id: owner }, chat: { id: owner, type: "private" }, telegram,
    callbackQuery: { id: "offline-public-approve", message: { message_id: preview.messageId, chat: { id: owner, type: "private" } } },
    answerCbQuery: async () => true, reply: async (text: string) => { replies.push(text); return { message_id: ++nextId }; }, editMessageCaption: async (text: string) => { replies.push(text); return true; },
  });
  await Promise.all([approve(), approve()]);
  const { job, name } = await take("meeting-discussion");
  assert.equal(job.topic, fields.title);
  assert.equal(job.caption, "Тема: " + fields.title);
  assert.equal(job.privateHostDraft,true); assert.equal(job.focus,"Личные истории");
  const questions = Array.from({ length: 20 }, (_, i) => ({
    ru: `Как вы относитесь к примеру номер ${i + 1}?`,
    hy: `Ինչպե՞ս եք վերաբերվում այս օրինակին ${i + 1}։`,
  }));
  const discussion = { topic: job.topic, format: job.format, questions, answerReview: {
    version: 1, status: "passed", reviewerThreadId: randomUUID(), checkedPairs: 190, repairRounds: 0,
    questionSha256: createHash("sha256").update(JSON.stringify(questions)).digest("hex"),
  }};
  const result = path.join(directory, "results", job.id + ".json");
  await fs.writeFile(result + ".tmp", JSON.stringify({ version: 1, id: job.id, ok: true, discussion }));
  await fs.rename(result + ".tmp", result);
  await fs.unlink(path.join(directory, "queue", name));
  const files = await fs.readdir(stateDir);
  assert.equal(files.length, 1);
  const readState = async () => JSON.parse(await fs.readFile(path.join(stateDir, files[0]!), "utf8"));
  for (let i = 0; i < 200 && (await readState()).status !== "awaiting_approval"; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await readState()).status, "awaiting_approval");
  assert.equal(photos.filter(photo => photo.id === "offline-public-target").length, 1);
  assert.equal(photos.filter(photo => photo.id === env.mainChatId).length, 1);
  assert.ok(replies.some(text => text.includes("успешно опубликован")));
  assert.equal(forbiddenDataWrites, 0);
  const packets = sentTexts.filter(m => /^\d+\. /m.test(m.text));
  assert.equal(packets.length, 1);
  assert.equal(packets[0]!.id, owner);
  assert.equal(packets[0]!.text.match(/^\d+\. /gm)?.length, 20);
  assert.equal((await fs.readdir(path.join(directory, "queue"))).filter(n => n.endsWith(".json")).length, 0);
  const published=JSON.parse(await fs.readFile(path.join(directory, "archive.json"),"utf8"));
  assert.ok(Date.parse(published.approvedAt)<=Date.parse(published.publishedAt));
  console.log("OK publication-admin-questions: approved channel + chat, duplicate approval, private preview only");
} finally {
  Object.assign(fs, { mkdir: originalMkdir, writeFile: originalWriteFile });
  for (const key of keys) { if (previous[key] == null) delete process.env[key]; else process.env[key] = previous[key]; }
  await fs.rm(directory, { recursive: true, force: true });
}
