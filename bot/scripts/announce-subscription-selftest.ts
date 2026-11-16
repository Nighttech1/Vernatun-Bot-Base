import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { generateSubscriptionAnnouncePhoto } from "../src/modules/preflightPoster/subscriptionPhoto.js";
import { aiAnnouncePhotoHtml, renderAiAnnouncePhoto } from "../src/modules/preflightPoster/renderAiAnnouncePhoto.js";
import { loadClubLogoPng, CLUB_LOGO_LAYOUT } from "../src/modules/shared/clubLogo.js";
import { registerPreflightPoster, runAnnounceDraftPipeline } from "../src/modules/preflightPoster/registerPreflightPoster.js";
import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { ensurePostTextMetaBlock } from "../src/modules/preflightPoster/generateAnnounce.js";
import { parseSheetAnnouncementResponse, sheetEventToAnnounceBrief, extractSheetNoteFromBrief } from "../src/modules/preflightPoster/fetchAnnouncementSheet.js";
import { saveLastMeetingAnnounceFromPublish, loadLastMeetingAnnounce, loadLastMeetingAnnounceText } from "../src/modules/broadcaster/lastMeetingAnnounce.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-announce-queue-"));
const fields = { post_text: "Встречаемся поговорить о Ереване.", title: "Ереван", subtitle: "", date: "8 ноября", time: "19:00", location: "Клуб", footer: "" };
const plainFactsCaption = "Обсудим границы личной свободы.\n\n10.11.26, 20:00\nЦиферблат, 1-я Тверская-Ямская улица, 16/23с1";
const plainFacts = { date: "10.11.26", time: "20:00", location: "Циферблат, 1-я Тверская-Ямская улица, 16/23с1" };
assert.equal(ensurePostTextMetaBlock(plainFactsCaption, plainFacts), plainFactsCaption, "Existing plain date/time/address must not be duplicated");
assert.ok(ensurePostTextMetaBlock("Обсудим границы личной свободы.", plainFacts).includes("📅 Дата и время: 10.11.26, 20:00"), "Missing meeting facts must still be appended");
const photo = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#123456" } }).png().toBuffer();
const writeStatus = async (ready: boolean, updatedAt = Date.now()) => fs.writeFile(path.join(root, "worker-status.json"), JSON.stringify({ version: 1, ready, updatedAt }));
const queueOptions = { queueRoot: root, timeoutMs: 1000, pollMs: 5 };
async function nextJob() {
  for (let i = 0; i < 100; i++) {
    const files = (await fs.readdir(path.join(root, "queue"))).filter(x => x.endsWith(".json"));
    if (files.length) return JSON.parse(await fs.readFile(path.join(root, "queue", files[0]!), "utf8"));
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Queue job not observed");
}
try {
  for (const dir of ["queue", "results"]) await fs.mkdir(path.join(root, dir));
  await fs.writeFile(path.join(root, "worker-status.json"), JSON.stringify({ version: 1, ready: true }));
  assert.equal((await generateSubscriptionAnnouncePhoto(100, "Встреча клуба", "Editorial", queueOptions)).ok, false);
  await writeStatus(true, Date.now() - 60_000);
  const stale = await generateSubscriptionAnnouncePhoto(100, "Тема: Ереван, встречаемся в клубе", "Editorial", queueOptions);
  assert.equal(stale.ok, false);
  assert.equal((await fs.readdir(path.join(root, "queue"))).length, 0);
  await writeStatus(true);
  const rawNote = '  Ссылка на запись https://example.test/signup\r\n---\r\n*Не переписывать*\r\n  Условия: «особые слова»  \n';
  const event = parseSheetAnnouncementResponse({ found: true, event: { topic: "Ереван, встречаемся в клубе", date: "8 ноября", time: "19:00", place: "Клуб", note: rawNote } });
  assert.ok(event);
  assert.equal(event.note, rawNote);
  const brief = sheetEventToAnnounceBrief(event).replace("\nПримечание:", "\n*Обязательная регистрация: @club*\nПримечание:");
  assert.equal(extractSheetNoteFromBrief(brief), rawNote);
  const promise = generateSubscriptionAnnouncePhoto(100, brief, "Editorial", queueOptions);
  const duplicate = await generateSubscriptionAnnouncePhoto(100, "Другой анонс", "Editorial", queueOptions);
  assert.equal(duplicate.ok, false);
  const job = await nextJob();
  assert.equal(job.version, 1);
  assert.equal(job.brief.includes("Обязательная регистрация"), false);
  assert.equal(job.brief.includes("https://example.test/signup"), false);
  assert.equal(job.brief.includes("Не переписывать"), false);
  assert.equal(job.brief.includes("особые слова"), false);
  assert.ok(job.brief.includes("Ереван"));
  assert.deepEqual(Object.keys(job).sort(), ["brief", "createdAt", "id", "kind", "systemPrompt", "version"]);
  await fs.writeFile(path.join(root, "results", `${job.id}.photo.png`), photo);
  await fs.writeFile(path.join(root, "results", `${job.id}.json`), JSON.stringify({ version: 1, id: job.id, ok: true, builtInImageGeneration: true, photoFile: `${job.id}.photo.png`, fields }));
  const result = await promise;
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.title, "Ереван, встречаемся в клубе");
    assert.equal(result.data.subtitle, "");
    assert.equal(result.data.post_text.split("Обязательная регистрация: @club").length - 1, 1);
    assert.equal(result.data.post_text.split("https://example.test/signup").length - 1, 1);
    assert.equal(result.data.post_text.slice(-rawNote.length), rawNote, "Source GET→brief→queue→final caption must preserve the entire raw cell");
    assert.equal(result.data.post_text.split("Не переписывать").length - 1, 1, "Asterisks inside the note must not create a second mandatory append");
    const previousMeta = process.env.BROADCASTER_LAST_ANNOUNCE_META;
    const previousImage = process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE;
    try {
      process.env.BROADCASTER_LAST_ANNOUNCE_META = path.join(root, "archive.json");
      process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = path.join(root, "archive.png");
      await saveLastMeetingAnnounceFromPublish({ text: result.data.post_text, pngBuffer: photo });
      assert.equal((await loadLastMeetingAnnounce())?.announceText, result.data.post_text, "Archived announcement must preserve raw footer for repeat broadcasts");
      assert.equal((await loadLastMeetingAnnounceText())?.announceText, result.data.post_text, "Text-only archive reader must preserve raw footer too");
    } finally {
      if (previousMeta === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_META; else process.env.BROADCASTER_LAST_ANNOUNCE_META = previousMeta;
      if (previousImage === undefined) delete process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE; else process.env.BROADCASTER_LAST_ANNOUNCE_IMAGE = previousImage;
    }
  }
  await fs.unlink(path.join(root, "queue", `${job.id}.json`));

  const invalid = generateSubscriptionAnnouncePhoto(101, "Ещё одна встреча в клубе", "Editorial", queueOptions);
  const badJob = await nextJob();
  await fs.writeFile(path.join(root, "results", `${badJob.id}.json`), JSON.stringify({ version: 1, id: badJob.id, ok: true, builtInImageGeneration: true, photoFile: "../../outside.png", fields }));
  assert.equal((await invalid).ok, false);
  await fs.unlink(path.join(root, "queue", `${badJob.id}.json`));

  const controller = new AbortController();
  const cancelled = generateSubscriptionAnnouncePhoto(102, "Отменяем эту встречу", "Editorial", { ...queueOptions, signal: controller.signal });
  const cancelJob = await nextJob();
  controller.abort();
  assert.equal((await cancelled).ok, false);
  assert.equal(await fs.readFile(path.join(root, "queue", `${cancelJob.id}.cancel`), "utf8"), "cancelled");
  await fs.unlink(path.join(root, "queue", `${cancelJob.id}.json`));

  // A slow image task must not keep the Telegraf update handler waiting.
  const previousProvider = process.env.ANNOUNCE_IMAGE_PROVIDER;
  const previousQueue = process.env.VERNATUN_ANNOUNCE_QUEUE_DIR;
  try {
    process.env.ANNOUNCE_IMAGE_PROVIDER = "codex-subscription";
    process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = root;
    const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
    const mockBot = {
      command: () => {},
      action: (name: string, handler: (ctx: unknown) => Promise<void>) => handlers.set(name, handler),
      telegram: { sendMessage: async () => ({ message_id: 7 }), editMessageText: async () => true },
    } as unknown as Telegraf;
    const prisma = { contentConfig: { findUnique: async () => null } } as unknown as PrismaClient;
    const env = { botCreatorTelegramUserId: 200, cartelTelegramUserIdsFromEnv: [] } as unknown as EnvShape;
    registerPreflightPoster(mockBot, prisma, env, {});
    const pending = await Promise.race([
      runAnnounceDraftPipeline(mockBot, prisma, 200, {}, env, "Тема: Ереван, клуб, 8 ноября 19:00"),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Telegram handler blocked by image generation")), 1000)),
    ]);
    assert.deepEqual(pending, { ok: true, pending: true });
    const backgroundJob = await nextJob();
    await handlers.get("pf_ann_cancel")!({ from: { id: 200 }, chat: { id: 200, type: "private" }, callbackQuery: { message: { message_id: 7, chat: { id: 200, type: "private" } } }, answerCbQuery: async () => true, editMessageCaption: async () => true, editMessageText: async () => true });
    for (let i = 0; i < 100; i++) {
      if (await fs.stat(path.join(root, "queue", `${backgroundJob.id}.cancel`)).catch(() => null)) break;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.ok(await fs.stat(path.join(root, "queue", `${backgroundJob.id}.cancel`)));
    const queuedJobs = await Promise.all((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).map(async name => JSON.parse(await fs.readFile(path.join(root, "queue", name), "utf8"))));
    assert.equal(queuedJobs.some(job => job.kind === "meeting-discussion"), false, "Preview and cancellation must not request discussion questions");
  } finally {
    if (previousProvider == null) delete process.env.ANNOUNCE_IMAGE_PROVIDER; else process.env.ANNOUNCE_IMAGE_PROVIDER = previousProvider;
    if (previousQueue == null) delete process.env.VERNATUN_ANNOUNCE_QUEUE_DIR; else process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = previousQueue;
  }

  const logo = await loadClubLogoPng();
  assert.ok(logo, "Original club logo must exist");
  const html = aiAnnouncePhotoHtml(photo, logo!);
  assert.equal((html.match(/<img /g) ?? []).length, 2);
  assert.ok(html.includes("right:40px") && html.includes("top:36px") && html.includes("width:200px"));
  assert.equal(/https?:\/\//.test(html), false);
  assert.equal(html.includes("<script"), false);
  const rendered = await renderAiAnnouncePhoto(photo);
  assert.equal(rendered.ok, true);
  if (rendered.ok) {
    const { data, info } = await sharp(rendered.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    assert.equal(info.width, 1080); assert.equal(info.height, 1350);
    const logoMeta = await sharp(logo!).metadata();
    const left = 1080 - CLUB_LOGO_LAYOUT.marginRight - CLUB_LOGO_LAYOUT.maxWidth;
    const bottom = CLUB_LOGO_LAYOUT.marginTop + Math.ceil((logoMeta.height! / logoMeta.width!) * CLUB_LOGO_LAYOUT.maxWidth);
    let changedInside = 0;
    let changedOutside = 0;
    for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
      const p = (y * info.width + x) * info.channels;
      const changed = Math.abs(data[p]! - 18) + Math.abs(data[p + 1]! - 52) + Math.abs(data[p + 2]! - 86) > 3;
      if (!changed) continue;
      if (x >= left && x < left + CLUB_LOGO_LAYOUT.maxWidth && y >= CLUB_LOGO_LAYOUT.marginTop && y < bottom) changedInside++;
      else changedOutside++;
    }
    assert.ok(changedInside > 1000, "Logo should visibly change the top-right region");
    assert.equal(changedOutside, 0, "No text, tint, or layout may alter the rest of the photo");
  }
  console.log("OK announce-subscription-selftest: queue, provenance/path rejection, nonblocking Telegram handler and cancellation, offline HTML top-right logo pixel bounds");
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
