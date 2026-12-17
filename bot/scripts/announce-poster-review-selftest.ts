import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import type { PrismaClient } from "@prisma/client";
import type { Telegraf } from "telegraf";
import type { EnvShape } from "../src/env.js";
import { loadClubLogoPng } from "../src/modules/shared/clubLogo.js";
import { chooseWordmarkVariant, containAnnouncePoster, recolorClubWordmark } from "../src/modules/preflightPoster/posterLogo.js";
import { aiAnnouncePhotoHtml, renderAiAnnouncePhoto } from "../src/modules/preflightPoster/renderAiAnnouncePhoto.js";
import { reviewSubscriptionAnnouncePoster } from "../src/modules/preflightPoster/announcementDirector.js";
import { canApproveAnnounceDraft } from "../src/modules/preflightPoster/types.js";
import { registerPreflightPoster, runAnnounceDraftPipeline } from "../src/modules/preflightPoster/registerPreflightPoster.js";

const logo = (await loadClubLogoPng())!;
assert.ok(logo);
const original = await sharp(logo).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
for (const variant of ["black", "white"] as const) {
  const recolored = await recolorClubWordmark(logo, variant);
  assert.ok(recolored.wordmarkTop > 319 && recolored.wordmarkTop < 350);
  const pixels = await sharp(recolored.png).ensureAlpha().raw().toBuffer();
  assert.deepEqual(pixels.subarray(0, recolored.wordmarkTop * original.info.width * 4), original.data.subarray(0, recolored.wordmarkTop * original.info.width * 4), "Emblem RGBA must be exact");
  for (let p = 0; p < pixels.length; p += 4) {
    assert.equal(pixels[p + 3], original.data[p + 3], "All alpha must remain exact");
    if (p >= recolored.wordmarkTop * original.info.width * 4 && pixels[p + 3]! > 0) {
      assert.deepEqual([...pixels.subarray(p, p + 3)], variant === "black" ? [0, 0, 0] : [255, 255, 255]);
    }
  }
}
const white = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#ffffff" } }).png().toBuffer();
const black = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#000000" } }).png().toBuffer();
assert.equal(await chooseWordmarkVariant(white, logo), "black");
assert.equal(await chooseWordmarkVariant(black, logo), "white");
const darkWordmarkOnly = await sharp(white).composite([{ input: await sharp({ create: { width: 200, height: 70, channels: 3, background: "#000000" } }).png().toBuffer(), left: 840, top: 165 }]).png().toBuffer();
assert.equal(await chooseWordmarkVariant(darkWordmarkOnly, logo), "white", "Sample the actual wordmark, not the rest of the corner");
const cornerColors = ["#ff0000", "#00ff00", "#ffff00", "#ff00ff"];
const cornerBuffers = await Promise.all(cornerColors.map(background => sharp({ create: { width: 40, height: 40, channels: 3, background } }).png().toBuffer()));
const wide = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "#123456" } }).composite([
  { input: cornerBuffers[0]!, left: 0, top: 0 }, { input: cornerBuffers[1]!, left: 1960, top: 0 },
  { input: cornerBuffers[2]!, left: 0, top: 960 }, { input: cornerBuffers[3]!, left: 1960, top: 960 },
]).png().toBuffer();
const contained = await containAnnouncePoster(wide);
const frame = await sharp(contained.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
for (const [i, [x, y]] of [[5, 410], [1074, 410], [5, 939], [1074, 939]].entries()) {
  const p = (y! * 1080 + x!) * 3;
  assert.deepEqual([...frame.data.subarray(p, p + 3)], [[255, 0, 0], [0, 255, 0], [255, 255, 0], [255, 0, 255]][i], "All four native corners must survive contain");
}

assert.equal(canApproveAnnounceDraft({}), true, "Legacy gate unchanged");
assert.equal(canApproveAnnounceDraft({ generationProvider: "codex-subscription" }), false);
assert.equal(canApproveAnnounceDraft({ generationProvider: "codex-subscription", artDirectorReview: { verdict: "remarks", remarks: ["Исправить дату"] } }), false);
assert.equal(canApproveAnnounceDraft({ generationProvider: "codex-subscription", artDirectorReview: { verdict: "approve", remarks: ["Contradictory"] } }), false);
assert.equal(canApproveAnnounceDraft({ generationProvider: "codex-subscription", artDirectorReview: { verdict: "approve", remarks: [] } }), true);

const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-director-"));
const previousProvider = process.env.ANNOUNCE_IMAGE_PROVIDER;
const previousQueue = process.env.VERNATUN_ANNOUNCE_QUEUE_DIR;
const fields = { post_text: "Обсуждаем Ереван.", title: "Ереван", subtitle: "Говорим вместе", date: "8 ноября", time: "19:00", location: "Клуб", footer: "" };
async function heartbeat() {
  const temp = path.join(root, "heartbeat.tmp");
  await fs.writeFile(temp, JSON.stringify({ version: 1, ready: true, updatedAt: Date.now() }));
  await fs.rename(temp, path.join(root, "worker-status.json"));
}
async function nextJob(kind: string) {
  await heartbeat();
  for (let i = 0; i < 200; i++) {
    for (const name of await fs.readdir(path.join(root, "queue"))) {
      if (!name.endsWith(".json")) continue;
      const job = JSON.parse(await fs.readFile(path.join(root, "queue", name), "utf8"));
      if (job.kind === kind) return job;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`No ${kind} job`);
}
async function respondReview(job: { id: string; sourceJobId: string }, verdict: string, remarks: string[]) {
  await fs.writeFile(path.join(root, "results", `${job.id}.json`), JSON.stringify({ version: 1, id: job.id, ok: true, sourceJobId: job.sourceJobId, review: { verdict, remarks } }));
  await fs.unlink(path.join(root, "queue", `${job.id}.json`));
}
try {
  for (const name of ["queue", "results"]) await fs.mkdir(path.join(root, name));
  await heartbeat();
  process.env.VERNATUN_POSTER_NATIVE = "0";
  const rendered = await renderAiAnnouncePhoto(white, fields);
  assert.equal(rendered.ok, true);
  if (!rendered.ok) throw new Error(rendered.error);
  assert.ok(rendered.html.includes("data:font/otf;base64,") && rendered.html.includes(fields.title));
  assert.equal(rendered.logo.variant, "black");
  // A flat fixture compresses to a few KB and cannot expose the production timeout.
  const pixels = randomBytes(1080 * 1350 * 3);
  const dense = await sharp(pixels, { raw: { width: 1080, height: 1350, channels: 3 } }).png().toBuffer();
  assert.ok(dense.length > 4_000_000);
  assert.ok(!aiAnnouncePhotoHtml(null, logo).includes('<img class="photo"'));
  const proofPhoto = await renderAiAnnouncePhoto(dense, fields);
  if (!proofPhoto.ok) throw new Error(proofPhoto.error);
  assert.match(proofPhoto.html, /<img class="photo" alt="" src="data:image\/png;base64,/);
  assert.doesNotMatch(proofPhoto.html, /poster-background|poster-photo/);
  const frame = await sharp(proofPhoto.png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([frame.info.width, frame.info.height], [1080, 1350]);
  const at = (x: number, y: number) => (1080 * y + x) * 3;
  for (let y = 0; y < 500; y++) {
    assert.ok(frame.data.subarray(at(0, y), at(800, y)).equals(pixels.subarray(at(0, y), at(800, y))), "Uncovered photo must survive exactly");
  }
  assert.ok(!frame.data.subarray(at(0, 1250)).equals(pixels.subarray(at(0, 1250))), "Missing text and shading");
  const badPhoto = await renderAiAnnouncePhoto(Buffer.from("invalid"), fields);
  assert.ok(!badPhoto.ok && /фотограф/.test(badPhoto.error) && !/Chromium/.test(badPhoto.error));
  process.env.VERNATUN_POSTER_NATIVE = "1";
  const native = await renderAiAnnouncePhoto(dense, { ...fields, title: "Новогодние истории", subtitle: "Վերնատուն", location: "Циферблат, 1-я Тверская-Ямская улица, 16/23с1" });
  if (!native.ok) throw Error(native.error);
  const nativeRaw = await sharp(native.png).removeAlpha().raw().toBuffer();
  assert.equal(nativeRaw.length, pixels.length);
  assert.ok(nativeRaw.subarray(0, at(0, 35)).equals(pixels.subarray(0, at(0, 35))));
  assert.ok(!nativeRaw.subarray(at(0, 36), at(0, 236)).equals(pixels.subarray(at(0, 36), at(0, 236))));
  let bright = 0;
  for (let i = at(0, 1040); i < nativeRaw.length; i += 3) {
    if (nativeRaw[i]! > 245 && nativeRaw[i+1]! > 245 && nativeRaw[i+2]! > 245) bright++;
  }
  assert.ok(bright > 1000, "Native text must be visible above the gradient");
  assert.equal((await renderAiAnnouncePhoto(white, { ...fields, title: "Ш".repeat(160) })).ok, false);
  process.env.VERNATUN_POSTER_NATIVE = "0";
  const sourceId = "12345678-1234-4234-9234-123456789abc";
  const layouts = ["left-editorial", "bottom-cinema", "upper-left-open", "central-pause", "diagonal-story", "lower-left-observation"];
  for (const layout of layouts) {
    const proof = await renderAiAnnouncePhoto(white, { ...fields, title: "Новогодние истории", subtitle: "", date: "15.12.26", time: "20:00", location: "Циферблат, 1-я Тверская-Ямская улица, 16/23с1" }, layout);
    if (!proof.ok) throw new Error(proof.error);
    const size = (tag: string) => Number(proof.html.match(new RegExp("<" + tag + '[^>]*font-size: ([0-9]+)px'))?.[1]);
    console.log("TYPE", layout, size("header"), size("footer"));
    assert.ok(size("header") >= 94 && size("header") > 1.8 * size("footer"));
    assert.ok(size("footer") >= 40);
    const shadedHeight = Number(proof.html.match(/--base: ([0-9.]+)px/)?.[1]);
    assert.ok(shadedHeight > 0 && shadedHeight <= 555, "Type must stay below the main action");
    assert.ok(proof.html.includes("Новогодние истории"));
  }
  assert.equal((await renderAiAnnouncePhoto(white, { ...fields, title: "Ш".repeat(160) })).ok, false, "Never shrink a broken heading to microprint");
  await heartbeat();
  const first = reviewSubscriptionAnnouncePoster(sourceId, rendered.png, fields, rendered.logo, { queueRoot: root, timeoutMs: 1000, pollMs: 5 });
  const reviewJob = await nextJob("art-director-review");
  assert.ok(await fs.stat(path.join(root, "results", reviewJob.photoFile)), "Image exists before the job is visible");
  assert.equal(reviewJob.sourceJobId, sourceId);
  await respondReview(reviewJob, "remarks", ["Дата на афише не читается"]);
  const result = await first;
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.review.verdict, "remarks");
  const malformed = reviewSubscriptionAnnouncePoster(sourceId, rendered.png, fields, rendered.logo, { queueRoot: root, timeoutMs: 1000, pollMs: 5 });
  await respondReview(await nextJob("art-director-review"), "approve", ["But date is wrong"]);
  assert.equal((await malformed).ok, false, "Never approve contradictory model output");

  process.env.ANNOUNCE_IMAGE_PROVIDER = "codex-subscription";
  process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = root;
  const handlers = new Map<string, (ctx: unknown) => Promise<void>>();
  const sent: { callback_data?: string }[][][] = [];
  const photoMessageIds: number[] = []; let nextMessageId = 0;
  let photoDelay: Promise<void> | undefined; let strippedCanceledKeyboard = false;
  const replies: string[] = [];
  const privateMessages: string[] = [];
  const textControls: { id: number; buttons: { callback_data?: string }[] }[] = [];
  const progress: string[] = [];
  const mockBot = {
    command: () => {}, action: (name: string, handler: (ctx: unknown) => Promise<void>) => handlers.set(name, handler),
    telegram: { sendMessage: async (_id: number, text: string, extra?: { reply_markup?: { inline_keyboard: { callback_data?: string }[][] } }) => {
      privateMessages.push(text);
      const id = ++nextMessageId;
      if (extra?.reply_markup) textControls.push({ id, buttons: extra.reply_markup.inline_keyboard.flat() });
      return { message_id: id };
    }, editMessageText: async (_uid: number, _id: number, _inline: unknown, message: string) => { progress.push(message); return true; }, editMessageReplyMarkup: async () => { strippedCanceledKeyboard = true; return true; },
      sendPhoto: async (_id: number, _photo: unknown, extra: { reply_markup: { inline_keyboard: { callback_data?: string }[][] } }) => { if (_id !== 505 && _id !== 506) throw Error("offline public send"); sent.push(extra.reply_markup?.inline_keyboard ?? []); const message_id = ++nextMessageId; photoMessageIds.push(message_id); if (photoDelay) await photoDelay; return { message_id }; } },
  } as unknown as Telegraf;
  const prisma = { contentConfig: { findUnique: async () => null } } as unknown as PrismaClient;
  const env = { testChatId: "", mainChatId: "", telegramChannelId: "", cartelTelegramUserIdsFromEnv: [505, 506] } as unknown as EnvShape;
  registerPreflightPoster(mockBot, prisma, env, {});
  assert.deepEqual(await runAnnounceDraftPipeline(mockBot, prisma, 505, {}, env, "Ереван, 8 ноября 19:00, Клуб"), { ok: true, pending: true });
  const generationJob = await nextJob("generation");
  await fs.writeFile(path.join(root, "results", `${generationJob.id}.photo.png`), white);
  await fs.writeFile(path.join(root, "results", `${generationJob.id}.json`), JSON.stringify({ version: 1, id: generationJob.id, ok: true, builtInImageGeneration: true, photoFile: `${generationJob.id}.photo.png`, fields: { ...fields, post_text: "Обсуждаем Ереван. ".repeat(80) } }));
  await fs.unlink(path.join(root, "queue", `${generationJob.id}.json`));
  await respondReview(await nextJob("art-director-review"), "remarks", ["Нужен более читаемый заголовок"]);
  for (let i = 0; i < 100 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sent.length, 1, "Show the first rendered draft even when corrections are needed");
  assert.equal(sent[0]!.flat().length, 0, "Long previews put controls only below the text");
  const controls = textControls.at(-1)!;
  assert.equal(controls.id, nextMessageId);
  assert.deepEqual(controls.buttons.map(b => b.callback_data), ["pf_ann_as_is", "pf_ann_remarks", "pf_ann_regen", "pf_ann_cancel"]);
  assert.ok(!privateMessages.some(text => text.includes("Нужен более читаемый")));
  const notes: string[] = [];
  const context = (id: number) => ({ from: { id: 505 }, chat: { id: 505, type: "private" },
    callbackQuery: { message: { message_id: id, chat: { id: 505, type: "private" }, text: "preview" } },
    telegram: mockBot.telegram, answerCbQuery: async () => {}, reply: async (text: string) => { notes.push(text); } });
  await handlers.get("pf_ann_as_is")!(context(photoMessageIds[0]!));
  await handlers.get("pf_ann_ok")!(context(controls.id));
  assert.equal(notes.length, 0);
  await handlers.get("pf_ann_remarks")!(context(controls.id));
  assert.ok(notes.some(text => text.includes("Нужен более читаемый")));
  await handlers.get("pf_ann_as_is")!(context(controls.id));
  assert.ok(notes.some(text => text.includes("Ошибка публикации")), "Explicit acceptance reaches the offline publisher");
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 0);
  // A properly approved preview still must not request questions when publication
  // fails (here: no configured channel/chat destinations). No live sends or data writes.
  assert.deepEqual(await runAnnounceDraftPipeline(mockBot, prisma, 506, {}, env, "Ереван, 8 ноября 19:00, Клуб"), { ok: true, pending: true });
  const secondGeneration = await nextJob("generation");
  await fs.writeFile(path.join(root, "results", `${secondGeneration.id}.photo.png`), white);
  await fs.writeFile(path.join(root, "results", `${secondGeneration.id}.json`), JSON.stringify({ version: 1, id: secondGeneration.id, ok: true, builtInImageGeneration: true, photoFile: `${secondGeneration.id}.photo.png`, fields }));
  await fs.unlink(path.join(root, "queue", `${secondGeneration.id}.json`));
  await respondReview(await nextJob("art-director-review"), "approve", []);
  for (let i = 0; i < 100 && sent.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sent.length, 2);
  assert.equal(sent[1]!.flat().some(button => button.callback_data === "pf_ann_ok"), true);
  const callbackAnswers: string[] = [];
  const oldPreviewId = photoMessageIds.at(-1);
  assert.deepEqual(await runAnnounceDraftPipeline(mockBot, prisma, 506, {}, env, "Ереван, 8 ноября 19:00, Клуб"), { ok: true, pending: true });
  const thirdGeneration = await nextJob("generation");
  await fs.writeFile(path.join(root, "results", `${thirdGeneration.id}.photo.png`), white);
  await fs.writeFile(path.join(root, "results", `${thirdGeneration.id}.json`), JSON.stringify({ version: 1, id: thirdGeneration.id, ok: true, builtInImageGeneration: true, photoFile: `${thirdGeneration.id}.photo.png`, fields }));
  await fs.unlink(path.join(root, "queue", `${thirdGeneration.id}.json`));
  await respondReview(await nextJob("art-director-review"), "approve", []);
  for (let i = 0; i < 100 && sent.length < 3; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sent.length, 3);
  const oldContext = { from: { id: 506 }, chat: { id: 506, type: "private" }, callbackQuery: { message: { message_id: oldPreviewId, chat: { id: 506, type: "private" } } }, telegram: mockBot.telegram,
    answerCbQuery: async (text: string) => { callbackAnswers.push(text); }, reply: async (text: string) => { replies.push(text); }, editMessageCaption: async () => true };
  await handlers.get("pf_ann_ok")!(oldContext);
  await handlers.get("pf_ann_regen")!(oldContext);
  await handlers.get("pf_ann_cancel")!(oldContext);
  assert.ok(callbackAnswers.some(text => text.includes("устарел")), "Old preview buttons must not publish, regenerate or cancel a newer draft");
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 0);
  const failedPublishContext = { from: { id: 506 }, chat: { id: 506, type: "private" }, callbackQuery: { message: { message_id: photoMessageIds.at(-1), chat: { id: 506, type: "private" } } }, telegram: mockBot.telegram,
    answerCbQuery: async (text: string) => { callbackAnswers.push(text); }, reply: async (text: string) => { replies.push(text); }, editMessageCaption: async () => true };
  env.telegramChannelId = "offline-new-channel";
  await handlers.get("pf_ann_ok")!(failedPublishContext);
  assert.ok(replies.some(text => text.includes("Получатели изменились после превью")), "Changed public destinations require a fresh preview");
  assert.equal(sent.length, 3, "Changed recipients must not receive a public photo");
  env.telegramChannelId = "";
  await Promise.all([handlers.get("pf_ann_ok")!(failedPublishContext), handlers.get("pf_ann_ok")!(failedPublishContext)]);
  assert.ok(callbackAnswers.includes("Публикация уже выполняется"), "Duplicate approval callbacks must not run publication twice");
  assert.ok(replies.some(text => text.includes("часть сообщений могла отправиться")));
  assert.equal(privateMessages.some(text => text.includes("Готовлю для вас 20")), false);
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 0, "Failed publication must not queue discussion questions");
  // Cancel while Telegram's preview photo send is suspended: its eventual
  // successful return must never resurrect a publishable draft.
  let releasePhoto!: () => void;
  photoDelay = new Promise<void>(resolve => { releasePhoto = resolve; });
  assert.deepEqual(await runAnnounceDraftPipeline(mockBot, prisma, 506, {}, env, "Ереван, 8 ноября 19:00, Клуб"), { ok: true, pending: true });
  const pendingCancelMessageId = nextMessageId;
  const canceledGeneration = await nextJob("generation");
  await fs.writeFile(path.join(root, "results", `${canceledGeneration.id}.photo.png`), white);
  await fs.writeFile(path.join(root, "results", `${canceledGeneration.id}.json`), JSON.stringify({ version: 1, id: canceledGeneration.id, ok: true, builtInImageGeneration: true, photoFile: `${canceledGeneration.id}.photo.png`, fields }));
  await fs.unlink(path.join(root, "queue", `${canceledGeneration.id}.json`));
  await respondReview(await nextJob("art-director-review"), "approve", []);
  for (let i = 0; i < 100 && sent.length < 4; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(sent.length, 4);
  const pendingCancelContext = { ...failedPublishContext, editMessageText: async () => true, callbackQuery: { message: { message_id: pendingCancelMessageId, text: "pending", chat: { id: 506, type: "private" } } } };
  await handlers.get("pf_ann_cancel")!(pendingCancelContext);
  releasePhoto(); photoDelay = undefined;
  for (let i = 0; i < 100 && !strippedCanceledKeyboard; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(strippedCanceledKeyboard, true);
  const answersBefore = callbackAnswers.length;
  await handlers.get("pf_ann_ok")!({ ...failedPublishContext, callbackQuery: { message: { message_id: photoMessageIds.at(-1), chat: { id: 506, type: "private" } } } });
  assert.ok(callbackAnswers.slice(answersBefore).some(text => text.includes("устарел")), "Canceled delayed preview must not resurrect an approvable draft");
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 0);
  await heartbeat();
  assert.ok((await runAnnounceDraftPipeline(mockBot, prisma, 506, {}, env, "Ереван, 8 ноября 19:00, Клуб")).ok);
  const retrySource = await nextJob("generation");
  await fs.writeFile(path.join(root, "results", retrySource.id + ".photo.png"), white);
  await fs.writeFile(path.join(root, "results", retrySource.id + ".json"), JSON.stringify({ version: 1, id: retrySource.id, ok: true, builtInImageGeneration: true, photoFile: retrySource.id + ".photo.png", fields }));
  await fs.unlink(path.join(root, "queue", retrySource.id + ".json"));
  const unavailable = await nextJob("art-director-review");
  await fs.writeFile(path.join(root, "results", unavailable.id + ".json"), JSON.stringify({ version: 1, id: unavailable.id, ok: false, error: "review_timeout" }));
  await fs.unlink(path.join(root, "queue", unavailable.id + ".json"));
  for (let i = 0; i < 100 && sent.length < 5; i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(sent.at(-1)!.flat().some(button => button.callback_data === "pf_ann_recheck"));
  assert.ok(!sent.at(-1)!.flat().some(button => button.callback_data === "pf_ann_ok"));
  const retryContext = { ...failedPublishContext, callbackQuery: { message: { message_id: photoMessageIds.at(-1), chat: { id: 506, type: "private" } } } };
  assert.ok(!sent.at(-1)!.flat().some(button => button.callback_data === "pf_ann_as_is"));
  await handlers.get("pf_ann_as_is")!(retryContext);
  await handlers.get("pf_ann_recheck")!(oldContext);
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 0);
  await Promise.all([handlers.get("pf_ann_recheck")!(retryContext),handlers.get("pf_ann_recheck")!(retryContext)]);
  const retryReview = await nextJob("art-director-review");
  assert.equal(retryReview.sourceJobId, retrySource.id);
  assert.ok((await fs.readFile(path.join(root, "results", retryReview.photoFile))).equals(await fs.readFile(path.join(root, "results", unavailable.photoFile))));
  assert.equal((await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json")).length, 1);
  await respondReview(retryReview, "approve", []);
  for (let i = 0; i < 100 && !replies.some(x => x.includes("прошла проверку")); i++) await new Promise(resolve => setTimeout(resolve, 50));
  assert.ok(replies.some(x => x.includes("Афиша прошла проверку")));
  assert.equal(sent.length, 5);
  console.log("OK long preview, private notes, explicit send as-is, stale and unavailable review blocked");
  console.log("OK private review retry with identical PNG and no extra generation");
  console.log("OK announce-poster-review-selftest: exact emblem/alpha, black-white wordmark contrast, whole native frame, real review queue contract, failed review blocks approval and stale publish callbacks");
} finally {
  if (previousProvider == null) delete process.env.ANNOUNCE_IMAGE_PROVIDER; else process.env.ANNOUNCE_IMAGE_PROVIDER = previousProvider;
  if (previousQueue == null) delete process.env.VERNATUN_ANNOUNCE_QUEUE_DIR; else process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = previousQueue;
  await fs.rm(root, { recursive: true, force: true });
}
