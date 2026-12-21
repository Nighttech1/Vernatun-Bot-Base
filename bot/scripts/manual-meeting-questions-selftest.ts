import { selectQuestionFocus, parseMeetingRows, fetchClubMeeting } from "../src/modules/preflightPoster/registerMeetingQuestions.js";
import { selectFutureSheetAnnouncement, DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL as url } from "../src/modules/preflightPoster/fetchAnnouncementSheet.js";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Context, Telegraf } from "telegraf";
import type { EnvShape } from "../src/env.js";
import { CB_MEETING_QUESTIONS, cartelQuickInlineKeyboard } from "../src/help/familyMenu.js";
import { registerMeetingQuestions, type ManualMeetingQuestionsOptions } from "../src/modules/preflightPoster/registerMeetingQuestions.js";
import { DISCUSSION_FORMAT, type MeetingDiscussion } from "../src/modules/preflightPoster/meetingDiscussion.js";

const agenda='Дата,Время,Место,Тема,Примечание,Статус,Примечание к вопросам\n22.12.26,20:00,Клуб,Пока мы вместе,Платёж,1,"Среди своих, дружба\nТост и капсула времени"';
assert.equal(selectQuestionFocus(agenda,"Пока мы вместе","2026-12-22","20:00:00"),"Среди своих, дружба\nТост и капсула времени");
assert.equal(selectQuestionFocus(agenda,"Пока мы вместе","22.12.26","19:00"),"");
assert.equal(selectQuestionFocus(agenda+"\n23.12.26,20:00,Клуб,Пока мы вместе,,,Не та тема","Пока мы вместе"),"");
assert.throws(()=>selectQuestionFocus(agenda.replace("Примечание к вопросам","Старый столбец"),"Пока мы вместе"));
const creator = 42;
const env = { botCreatorTelegramUserId: creator } as EnvShape;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-manual-questions-"));
type Handler = (ctx: Context) => Promise<void>;

function guide(topic: string, long = false): MeetingDiscussion {
  const questions = Array.from({ length: 20 }, (_, i) => ({
    ru: long ? `Как ${"важный ".repeat(16)}выбор ${i + 1} меняет жизнь?` : `Как выбор номер ${i + 1} влияет на ваше развитие?`,
    hy: long ? `Ինչպե՞ս է ${"որոշում ".repeat(22)}${i + 1} ազդում կյանքի վրա։` : `Ինչպե՞ս է ${i + 1} որոշումն ազդում ձեր զարգացման վրա։`,
  }));
  return { format: DISCUSSION_FORMAT, topic, questions, answerReview: { version: 1, status: "passed",
    reviewerThreadId: "00000000-0000-4000-8000-000000000001", checkedPairs: 190, repairRounds: 2,
    questionSha256: createHash("sha256").update(JSON.stringify(questions)).digest("hex") } };
}
const sheet = (topic: string) => ({ ok: true as const, event: { topic, date: "10.11.26", time: "20:00", place: "Тестовое место", note: "Не передавать примечание модели" }, brief: "unused" });
function harness(name: string, options: ManualMeetingQuestionsOptions = {}, failQuestionPart = 0, configuredEnv = env) {
  const actions = new Map<string, Handler>();
  const commands = new Map<string, Handler>();
  const sent: { uid: number; text: string }[] = [];
  let questionParts = 0;
  const bot = { action: (key: string, handler: Handler) => actions.set(key, handler), command: (key: string, handler: Handler) => commands.set(key, handler),
    telegram: { sendMessage: async (uid: number, text: string) => {
      if (text.startsWith("🗣 20 вопросов") || /^\d+\. /u.test(text)) {
        questionParts++;
        if (questionParts === failQuestionPart) throw new Error("injected transport failure");
      }
      sent.push({ uid, text }); return { message_id: sent.length };
    } },
  } as unknown as Telegraf;
  const control = registerMeetingQuestions(bot, configuredEnv, { stateDir: path.join(root, name), ...options });
  return { actions, commands, sent, control };
}
function context(id: number, options: { uid?: number; chatId?: number; group?: boolean; callbackId?: string; bot?: boolean } = {}): Context {
  const uid = options.uid ?? creator;
  return { from: { id: uid, is_bot: options.bot ?? false }, chat: { id: options.chatId ?? uid, type: options.group ? "supergroup" : "private" },
    update: { update_id: id }, ...(options.callbackId ? { callbackQuery: { id: options.callbackId, data: CB_MEETING_QUESTIONS } } : {}),
    answerCbQuery: async () => {},
  } as unknown as Context;
}
async function until(predicate: () => boolean) { for (let n = 0; n < 100; n++) { if (predicate()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error("Fixture did not advance"); }

try {
  assert.ok(!JSON.stringify(cartelQuickInlineKeyboard()).includes(CB_MEETING_QUESTIONS));
  assert.ok(JSON.stringify(cartelQuickInlineKeyboard({ meetingQuestions: true })).includes("🗣 Сформировать вопросы"));
  const restore = harness("recovery-access", {publicationStateDir:path.join(root,"missing-publications")});
  const received:string[]=[];
  const invoke = (ctx:Context) => restore.commands.get("restore_questions")!({
    ...ctx,message:{text:"/restore_questions Тема"}, reply:async (value:string)=>received.push(value),
  } as unknown as Context);
  for (const bad of [{uid:7},{group:true},{bot:true},{chatId:123}]) await invoke(context(101,bad));
  assert.equal(received.length,0);
  await invoke(context(102));
  assert.equal(received.length,1);
  assert.match(received[0]!,/не запущено/);
  assert.equal(restore.sent.length,0);
  let fetchCount = 0, genCount = 0, currentTopic = "Первая активная тема";
  let release: (() => void) | undefined;
  let block = new Promise<void>(resolve => { release = resolve; });
  const calls: { topic: string; caption: string }[] = [];
  const h = harness("requests", { fetchMeeting: async () => { fetchCount++; return sheet(currentTopic); }, generate: async (topic, caption) => {
    genCount++; calls.push({ topic, caption }); await block;
    return { ok: true, discussion: guide(topic), jobId: `fixture-${genCount}` };
  } });
  for (const ctx of [context(1, { uid: 7, callbackId: "foreign" }), context(2, { group: true, callbackId: "group" }), context(3, { bot: true }), context(4, { chatId: 900 })]) {
    await h.actions.get(CB_MEETING_QUESTIONS)!(ctx);
  }
  await h.control.waitForIdle();
  assert.equal(fetchCount, 0); assert.equal(genCount, 0); assert.equal(h.sent.length, 0);
  const first = context(10, { callbackId: "first" });
  await h.actions.get(CB_MEETING_QUESTIONS)!(first);
  await until(() => genCount === 1);
  assert.equal(genCount, 1, "Handler returned while model is still blocked");
  await h.actions.get(CB_MEETING_QUESTIONS)!(first);
  currentTopic = "Изменённая активная тема";
  await h.actions.get(CB_MEETING_QUESTIONS)!(context(11, { callbackId: "while-busy" }));
  assert.equal(fetchCount, 1); assert.equal(genCount, 1);
  release!(); block = Promise.resolve();
  await h.control.waitForIdle();
  assert.ok(h.sent.every(message => message.uid === creator));
  assert.equal(h.sent.filter(message => message.text.startsWith("🗣 20 вопросов")).length, 1);
  assert.deepEqual(calls[0], { topic: "Первая активная тема", caption: "Тема: Первая активная тема" });
  await h.commands.get("meeting_questions")!(context(12)); await h.control.waitForIdle();
  assert.equal(genCount, 2); assert.equal(calls[1].topic, currentTopic);
  await h.commands.get("meeting_questions")!(context(12)); await h.control.waitForIdle(); assert.equal(genCount, 2);
  await h.commands.get("meeting_questions")!(context(13)); await h.control.waitForIdle(); assert.equal(genCount, 3, "Later intentional request is allowed");

  const restarted = harness("requests", { fetchMeeting: async () => { throw new Error("Duplicate must not fetch"); } });
  await restarted.actions.get(CB_MEETING_QUESTIONS)!(first); await restarted.control.waitForIdle(); assert.equal(restarted.sent.length, 0);

  const missingCreator = harness("missing", { fetchMeeting: async () => { throw new Error("Missing creator must not fetch"); } }, 0, {} as EnvShape);
  await missingCreator.commands.get("meeting_questions")!(context(19));
  await missingCreator.actions.get(CB_MEETING_QUESTIONS)!(context(19, { callbackId: "missing" }));
  await missingCreator.control.waitForIdle();
  assert.equal(missingCreator.sent.length, 0);
  const direct = harness("explicit", {fetchMeeting: async () => {throw Error("unexpected Sheet call");},
    generate: async topic => ({ ok:true,discussion:guide(topic),jobId:"direct" })});
  await direct.commands.get("meeting_questions")!({...context(51), message:{text:"/meeting_questions Итоги года"}} as Context);
  await direct.control.waitForIdle();
  assert.ok(direct.sent.some(m => m.text.includes("20 вопросов") && m.text.includes("Итоги года") && m.uid===creator));
  const failedSheet = harness("sheet-failure", { fetchMeeting: async () => ({ ok: false, reason: "not_found" }), generate: async () => { throw new Error("Must not generate"); } });
  await failedSheet.commands.get("meeting_questions")!(context(20)); await failedSheet.control.waitForIdle();
  assert.ok(!failedSheet.sent.some(message => /^\d+\. /m.test(message.text)));
  assert.ok(failedSheet.sent.at(-1)?.text.includes("Не удалось"));
  for (const kind of ["failed", "unreviewed", "wrong-topic"] as const) {
    const invalid = harness(kind, { fetchMeeting: async () => sheet("Нужная тема встречи"), generate: async topic => {
      if (kind === "failed") return { ok: false, error: "secret diagnostics must not leak" };
      const result = guide(kind === "wrong-topic" ? "Другая тема встречи" : topic);
      if (kind === "unreviewed") delete (result as unknown as { answerReview?: unknown }).answerReview;
      return { ok: true, discussion: result, jobId: "invalid" };
    } });
    await invalid.commands.get("meeting_questions")!(context(21)); await invalid.control.waitForIdle();
    assert.ok(!invalid.sent.some(message => /^\d+\. /m.test(message.text)));
    assert.ok(!JSON.stringify(invalid.sent).includes("secret diagnostics"));
  }
  const partial = harness("partial", { fetchMeeting: async () => sheet("Нужная тема встречи"), generate: async topic => ({ ok: true, discussion: guide(topic, true), jobId: "long" }) }, 2);
  await partial.commands.get("meeting_questions")!(context(30)); await partial.control.waitForIdle();
  assert.equal(partial.sent.filter(message => message.text.startsWith("🗣 20 вопросов")).length, 1);
  assert.ok(partial.sent.at(-1)?.text.includes("Не все вопросы"));

  // Exercise the real queue adapter and result/provenance parser, not only injected generators.
  const queueRoot = path.join(root, "queue-worker");
  await fs.mkdir(path.join(queueRoot, "queue"), { recursive: true }); await fs.mkdir(path.join(queueRoot, "results"));
  await fs.writeFile(path.join(queueRoot, "worker-status.json"), JSON.stringify({ version: 1, ready: true, updatedAt: Date.now() }));
  const queued = harness("real-adapter", { readFocus:async()=>"Тост и капсула времени", fetchMeeting: async () => sheet("Тема настоящей очереди"), queueOptions: { queueRoot, pollMs: 5, timeoutMs: 2000 } });
  await queued.actions.get(CB_MEETING_QUESTIONS)!(context(40, { callbackId: "queue" }));
  let queuedFile = "";
  for (let n = 0; n < 100; n++) { queuedFile = (await fs.readdir(path.join(queueRoot, "queue"))).find(name => name.endsWith(".json")) ?? ""; if (queuedFile) break; await new Promise(r => setTimeout(r, 10)); }
  assert.ok(queuedFile);
  const job = JSON.parse(await fs.readFile(path.join(queueRoot, "queue", queuedFile), "utf8"));
  assert.equal(job.format, DISCUSSION_FORMAT); assert.equal(job.kind, "meeting-discussion");
  assert.equal(job.focus,"Тост и капсула времени");assert.equal(job.caption, `Тема: ${job.topic}`); assert.ok(!JSON.stringify(job).includes("Не передавать"));
  await fs.writeFile(path.join(queueRoot, "results", `${job.id}.json`), JSON.stringify({ version: 1, id: job.id, ok: true, discussion: guide(job.topic) }));
  await queued.control.waitForIdle();
  assert.ok(queued.sent.some(message => message.text.startsWith("🗣 20 вопросов")));
  assert.ok(queued.sent.every(message => message.uid === creator));
  console.log("OK manual-meeting-questions-selftest: owner-private button/command, fresh Sheet topic, nonblocking work, in-flight/update/restart dedup, intentional regeneration, reviewed queue provenance, private-only whole pairs and failure/partial no-retry; mocked transport only");
} finally {
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith("vernatun-manual-questions-"));
  await fs.rm(root, { recursive: true, force: true });
}

const csv='Дата,Время,Место,Тема,Примечание\r\n19.12.26,15:00,А,Старая тема,\r\n22.12.26,20:00,"Клуб, 4",Новая тема,"Строка 1\nСтрока 2"';
const rows=parseMeetingRows(csv);
const selected=selectFutureSheetAnnouncement(rows,new Date("2026-12-20T22:00:00Z"));
assert.ok(selected.ok && selected.event.topic==="Новая тема" && selected.event.note==="Строка 1\nСтрока 2");
assert.throws(()=>parseMeetingRows(csv.replace('Время','Объект')));
assert.throws(()=>parseMeetingRows(csv.slice(0,-1)));
assert.throws(()=>parseMeetingRows(csv.replace('22.12.26','32.12.26')));
console.log("OK direct sheet fallback skips stale meeting and preserves notes");

const fromRows=async()=>[{...rows[0],date:"2099-12-22"}];
assert.ok((await fetchClubMeeting(url,2,async()=>({ok:false,reason:"network_error"}),fromRows)).ok);
assert.ok(!(await fetchClubMeeting(url,2,async()=>({ok:false,reason:"access_denied"}),fromRows)).ok);
assert.ok(!(await fetchClubMeeting("other",2,async()=>({ok:false,reason:"network_error"}),fromRows)).ok);
console.log("OK same-source network fallback, access denial and custom sources unchanged");
