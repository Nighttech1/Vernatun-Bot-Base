import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Telegram } from "telegraf";
import { controlQuestions, captureQuestionDirection, formatMeetingDiscussion, parseMeetingDiscussion, restoreAdminQuestions, startMeetingDiscussionAfterPublish } from "../src/modules/preflightPoster/meetingDiscussion.js";
import { finalizeAnnounceFields } from "../src/modules/preflightPoster/generateAnnounce.js";

const topic = "Выбор и его последствия";
// Mechanical schema fixtures, NOT evidence of semantic answer diversity.
const questions = Array.from({ length: 20 }, (_, index) => ({
  ru: `Какие последствия выбора под номером ${index + 1} вы считаете самыми важными для своей повседневной жизни?`,
  hy: `Ձեր առօրյա կյանքի համար ${index + 1} համարի ընտրության ո՞ր հետևանքներն եք համարում ամենակարևորը։`,
}));
const reviewFor = (pairs: { ru: string; hy: string }[]) => ({ version: 1 as const, status: "passed" as const,
  reviewerThreadId: "ffffffff-ffff-4fff-8fff-ffffffffffff", checkedPairs: 190 as const, repairRounds: 0 as const,
  questionSha256: createHash("sha256").update(JSON.stringify(pairs)).digest("hex") });
const discussion = { format: "ru-hy-v2-answer-reviewed" as const, topic, questions, answerReview: reviewFor(questions) };
assert.equal(parseMeetingDiscussion(discussion, topic)?.questions.length, 20);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: { ...discussion.answerReview, repairRounds: 2 } }, topic)?.answerReview.repairRounds, 2);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: { ...discussion.answerReview, repairRounds: 3 } }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: undefined }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, format: "ru-hy-v1" }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: { ...discussion.answerReview, questionSha256: "0".repeat(64) } }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: { ...discussion.answerReview, checkedPairs: 189 } }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, answerReview: { ...discussion.answerReview, status: "repair" } }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, questions: questions.slice(0, 19) }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, questions: [...questions.slice(0, 19), questions[0]] }, topic), null);
assert.equal(parseMeetingDiscussion(discussion, "Другая тема"), null);
const chunks = formatMeetingDiscussion(discussion);
assert.ok(chunks.length >= 1);
assert.ok(chunks.every(chunk => chunk.length <= 4096));
assert.equal((chunks.join("\n").match(/^\d+\. /gm) ?? []).length, 20);
assert.equal(parseMeetingDiscussion({ ...discussion, format: undefined }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, questions: questions.map(pair => pair.ru) }, topic), null);
for (const badPair of [
  { ru: questions[0]!.ru },
  { ...questions[0], hy: "" },
  { ...questions[0], hy: questions[0]!.ru },
  { ...questions[0], hy: "Inchpes e yntrutyuny pokhum dzer kyanqy?" },
  { ...questions[0], ru: questions[0]!.hy },
  { ...questions[0], ru: "Согласны ли вы с таким решением и последствиями?" },
  { ...questions[0], hy: questions[1]!.hy },
  { ...questions[0], ru: questions[1]!.ru },
  { ...questions[0], hy: "ա".repeat(230) + "՞" },
  { ...questions[0], ru: questions[0]!.ru + "\nВторая строка?" },
  { ...questions[0], ru: "Как " + "а".repeat(146) + "?" },
]) assert.equal(parseMeetingDiscussion({ ...discussion, questions: [badPair, ...questions.slice(1)] }, topic), null);
for (const [index, pair] of questions.entries()) {
  const exactBlock = `${index + 1}. ${pair.ru}\n${pair.hy}`;
  assert.equal(chunks.filter(chunk => chunk.includes(exactBlock)).length, 1, "Each Russian question and its immediately following Armenian translation stay in one chunk");
}
assert.throws(() => formatMeetingDiscussion({ ...discussion, questions: questions.map(pair => pair.ru) } as never));
// Exact hard bounds are accepted without truncation, then one extra character is rejected.
const boundedQuestions = questions.map(pair => ({
  ru: pair.ru.slice(0, -1).padEnd(149, "а") + "?",
  hy: pair.hy.padEnd(230, "ա"),
}));
const boundedDiscussion = { ...discussion, questions: boundedQuestions, answerReview: reviewFor(boundedQuestions) };
assert.deepEqual(parseMeetingDiscussion(boundedDiscussion, topic)?.questions, boundedQuestions);
const boundedChunks = formatMeetingDiscussion(boundedDiscussion);
assert.ok(boundedChunks.length > 1);
assert.ok(boundedChunks.every(chunk => chunk.length <= 4096));
for (const [index, pair] of boundedQuestions.entries()) {
  assert.equal(boundedChunks.filter(chunk => chunk.includes(`${index + 1}. ${pair.ru}\n${pair.hy}`)).length, 1);
}
assert.equal(parseMeetingDiscussion({ ...discussion, questions: [{ ...boundedQuestions[0], ru: boundedQuestions[0]!.ru + "?" }, ...boundedQuestions.slice(1)] }, topic), null);
assert.equal(parseMeetingDiscussion({ ...discussion, questions: [{ ...boundedQuestions[0], hy: boundedQuestions[0]!.hy + "ա" }, ...boundedQuestions.slice(1)] }, topic), null);
const finalized = finalizeAnnounceFields({ post_text: "Встречаемся.", title: "Придуманный заголовок", subtitle: "Лишний подзаголовок", date: "8 ноября", time: "19:00", location: "Клуб", footer: "" },
  `Тема: ${topic}\nДата: 8 ноября\nНа картинке: «Другие слова»`, { exactTopicTitle: true });
assert.equal(finalized.title, topic);
assert.equal(finalized.subtitle, "");

const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-discussion-"));
const sent: { id: number | string; text: string }[] = [];
const controls:any[]=[];
let replaced=false;
const notices:string[]=[];
const telegram = {editMessageReplyMarkup:async()=>{replaced=true;},sendMessage: async (id: number | string, text: string, opts?:any) => { sent.push({ id, text }); if(opts?.reply_markup)controls.push({mid:sent.length,markup:opts.reply_markup}); return { message_id: sent.length }; } } as unknown as Telegram;
const options = { readFocus: async()=>"капсула времени",queueRoot: root, stateDir: path.join(root, "delivery-state"), timeoutMs: 1000, pollMs: 5 };
async function nextJob() {
  for (let i = 0; i < 100; i++) {
    const names = (await fs.readdir(path.join(root, "queue"))).filter(name => name.endsWith(".json"));
    if (names.length) return JSON.parse(await fs.readFile(path.join(root, "queue", names[0]!), "utf8"));
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Discussion job not observed");
}
async function commitResult(file:string, payload:string) {
  await fs.writeFile(file+".tmp",payload);
  await fs.rename(file+".tmp",file);
}
async function respond(job: { id: string }, result = discussion) {
  await commitResult(path.join(root, "results", `${job.id}.json`), JSON.stringify({ version: 1, id: job.id, ok: true, discussion: result }));
  await fs.unlink(path.join(root, "queue", `${job.id}.json`));
}
try {
  for (const directory of ["queue", "results"]) await fs.mkdir(path.join(root, directory));
  await fs.writeFile(path.join(root, "worker-status.json"), JSON.stringify({ version: 1, ready: true, updatedAt: Date.now() }));
  assert.deepEqual(await startMeetingDiscussionAfterPublish(telegram, 100, 1, topic, { ok: false }, options), { started: false, reason: "publication_failed" });
  assert.deepEqual(await startMeetingDiscussionAfterPublish(telegram, 100, 1, topic, { ok: true, sent: 0 }, options), { started: false, reason: "publication_failed" });
  assert.equal((await fs.readdir(path.join(root, "queue"))).length, 0);
  assert.equal(sent.length, 0, "Publication failure sends no questions and spends no Codex run");
  assert.deepEqual(await startMeetingDiscussionAfterPublish(telegram, 100, 1, topic, { ok: true, sent: 1, testOnly: true }, options), { started: false, reason: "publication_failed" });
  const dispatched = await startMeetingDiscussionAfterPublish(telegram, 100, 2, topic, { ok: true, sent: 1 }, options);
  assert.equal(dispatched.started, true);
  const duplicate = await startMeetingDiscussionAfterPublish(telegram, 100, 2, topic, { ok: true, sent: 1 }, options);
  assert.deepEqual(duplicate, { started: false, reason: "duplicate" });
  const job = await nextJob();
  assert.equal(job.kind, "meeting-discussion");
  assert.equal(job.topic, topic);
  assert.equal(job.format, "ru-hy-v2-answer-reviewed");
  assert.deepEqual(Object.keys(job).sort(), ["caption", "createdAt", "focus", "format", "id", "kind", "privateHostDraft", "topic", "version"]);
  await respond(job);
  if (!dispatched.started) throw new Error("Dispatch must start");
  const done = await dispatched.done;
  assert.equal(done.ok, true);
  assert.equal(done.deliveredParts,0);
  assert.ok(sent.every(message => message.id === 100), "Only the private owner preview may be sent");
  assert.equal((sent.map(message => message.text).join("\n").match(/^\d+\. /gm) ?? []).length, 20);

  for (const [index, pair] of questions.entries()) {
    assert.equal(sent.filter(message => message.text.includes(`${index + 1}. ${pair.ru}\n${pair.hy}`)).length, 1);
  }
  const directory=path.join(options.stateDir,"previews");
  function action(control:any,kind:string,uid=100,transport=telegram) {
    const data=control.markup.inline_keyboard.flat().find((b:any)=>b.callback_data.startsWith("mq:"+kind+":"))?.callback_data;
    assert.ok(data && Buffer.byteLength(data)<=64);
    const chat={type:"private",id:uid};
    return controlQuestions({chat,from:{id:uid},callbackQuery:{data,message:{chat,message_id:control.mid}},
      telegram:transport,answerCbQuery:async(msg:string)=>{notices.push(msg);},editMessageReplyMarkup:async()=>{},reply:async()=>{}} as any,100,directory);
  }
  const old=controls.at(-1)!;
  await action(old,"send",777);
  await action(old,"edit");
  let received="";
  const voice={from:{id:100},chat:{type:"private",id:100},message:{voice:{file_id:"test",duration:10}},
    telegram,reply:async()=>{}};
  const deps={directory,transcribe:async()=>"Больше о дружбе и тосте",generate:async (_t:string,_c:string,o:any)=>{
    received=o.focus;
    return {ok:true as const,discussion:discussion as any,jobId:"revised"};
  }};
  assert.equal(await captureQuestionDirection({...voice,from:{id:15}} as any,100,deps),false);
  assert.equal(await captureQuestionDirection(voice as any,100,deps),true);
  for(let i=0;i<400 && !replaced;i++)await new Promise(r=>setTimeout(r,5));
  assert.ok(replaced,"Old controls must be retired after the revised card is committed");
  assert.ok(received.includes("дружбе и тосте") && received.includes("капсула времени"));
  const revised=controls.at(-1)!;
  assert.notEqual(old,revised);
  await action(old,"send");
  assert.ok(sent.every(m=>m.id===100));
  await Promise.all([action(revised,"send"),action(revised,"send")]);
  await action(revised,"send");
  const inGroup=sent.filter(m=>m.id===-1004460503407);
  assert.ok(inGroup.length,JSON.stringify({notices,targets:sent.map(m=>m.id)}));
  assert.deepEqual(inGroup.map(m=>m.text),chunks);
  assert.ok(!inGroup.some(m=>m.text.includes("капсула времени")));
  console.log("OK focus: owner-only voice correction, no sends without consent, stale and duplicate approvals blocked");

  // A stale worker's legacy Russian-only result must fail without sending a single question.
  const legacyDispatch = await startMeetingDiscussionAfterPublish(telegram, 100, 4, topic, { ok: true, sent: 1 }, options);
  const legacyJob = await nextJob();
  await commitResult(path.join(root, "results", `${legacyJob.id}.json`), JSON.stringify({ version: 1, id: legacyJob.id, ok: true, discussion: { topic, questions: questions.map(pair => pair.ru) } }));
  await fs.unlink(path.join(root, "queue", `${legacyJob.id}.json`));
  if (!legacyDispatch.started) throw new Error("Legacy test must start");
  assert.deepEqual(await legacyDispatch.done, { ok: false, deliveredParts: 0 });
  const sentBeforeRetry = sent.length;
  assert.deepEqual(await startMeetingDiscussionAfterPublish(telegram, 100, 4, topic, { ok: true, sent: 1 }, options), { started: false, reason: "duplicate" });
  assert.equal(sent.length, sentBeforeRetry, "Legacy result is never automatically regenerated or resent");
  // Even a valid bilingual result in the new format cannot bypass the semantic gate.
  const unreviewedStart = sent.length;
  const unreviewedDispatch = await startMeetingDiscussionAfterPublish(telegram, 100, 5, topic, { ok: true, sent: 1 }, options);
  const unreviewedJob = await nextJob();
  await commitResult(path.join(root, "results", `${unreviewedJob.id}.json`), JSON.stringify({ version: 1, id: unreviewedJob.id, ok: true,
    discussion: { format: discussion.format, topic, questions } }));
  await fs.unlink(path.join(root, "queue", `${unreviewedJob.id}.json`));
  if (!unreviewedDispatch.started) throw new Error("Unreviewed test must start");
  assert.deepEqual(await unreviewedDispatch.done, { ok: false, deliveredParts: 0 });
  assert.ok(sent.slice(unreviewedStart).every(message => !/^\d+\. /m.test(message.text)), "Unreviewed questions are never delivered");
  let calls=0;
  const partial = { sendMessage:async()=>{calls++;if(calls===2)throw Error("partial");return{message_id:calls};} } as unknown as Telegram;
  const partialDispatch=await startMeetingDiscussionAfterPublish(telegram,100,3,topic,{ok:true,sent:1},options);
  await respond(await nextJob(),boundedDiscussion);
  if(!partialDispatch.started)throw Error("No preview");
  await partialDispatch.done;
  const partialControl=controls.at(-1)!;
  await action(partialControl,"send",100,partial);
  await action(partialControl,"send",100,partial);
  assert.equal(calls,2,"No retry after ambiguous Telegram response");
  // A completed semantic rejection may restart preparation once but never Telegram delivery.
  async function overlap(job: {id:string}) {
    await fs.unlink(path.join(root, "queue", job.id + ".json"));
    await commitResult(path.join(root, "results", job.id + ".json"), JSON.stringify({
      version:1, id:job.id, ok:false, error:"discussion_unavailable", stage:"review-after-repair-2", overlap:true,
    }));
  }
  for (const succeeds of [true,false]) {
    const mid = succeeds ? 81 : 82;
    const before = sent.length;
    const run = await startMeetingDiscussionAfterPublish(telegram, 100, mid, topic, {ok:true,sent:2}, options);
    if (!run.started) throw Error("No initial job");
    const first = await nextJob();
    await overlap(first);
    const retry = await nextJob();
    assert.notEqual(first.id, retry.id);
    assert.equal(retry.topic, topic);
    assert.equal(retry.freshAngles, true);
    assert.equal(sent.length,before);
    assert.deepEqual(await startMeetingDiscussionAfterPublish(telegram,100,mid,topic,{ok:true,sent:2},options),{started:false,reason:"duplicate"});
    if (succeeds) await respond(retry); else await overlap(retry);
    const result = await run.done;
    assert.equal(result.ok,succeeds);
    const delivery = sent.slice(before);
    assert.equal(delivery.length,succeeds ? chunks.length+1 : 2);
    assert.ok(delivery.every(m=>m.id===100));
    if (!succeeds) assert.ok(!JSON.stringify(controls.at(-1)).includes("mq:send:"));
    assert.deepEqual(await fs.readdir(path.join(root,"queue")),[]);
  }
  console.log("OK discussion overlap recovery: one fresh job, one reviewed delivery or no group send, duplicate callback blocked");
  const isolated = {...options, stateDir:path.join(root,"restore")};
  await fs.mkdir(isolated.stateDir);
  const key = "b".repeat(64);
  const file = path.join(isolated.stateDir,key+".json");
  const failed = {publicationKey:key,version:1,topic,status:"failed",deliveredParts:0,
    stage:"review-after-repair-2",errorCode:"discussion_unavailable",createdAt:Date.now()};
  for(const extra of [{deliveredParts:1},{discussion},{status:"sent"},{status:"sending"},{status:"pending"},
    {createdAt:Date.now()-86400001},{questionJobId:"prior"},{topic:"Другая тема"}]){
    await fs.writeFile(file,JSON.stringify({...failed,...extra}));
    assert.equal((await restoreAdminQuestions(telegram,100,topic,911,isolated)).started,false);
  }
  await fs.writeFile(file,JSON.stringify(failed));
  const pending = await Promise.all([911,912].map(i=>restoreAdminQuestions(telegram,100,topic,i,isolated)));
  assert.equal(pending.filter(r=>r.started).length,1);
  const recovery = pending.find(r=>r.started);
  if(!recovery?.started) throw Error("Missing recovery");
  const fresh = await nextJob();
  assert.equal(fresh.topic,topic);
  assert.equal(fresh.freshAngles,true);
  await respond(fresh);
  assert.ok((await recovery.done).ok);
  assert.equal((await restoreAdminQuestions(telegram,100,topic,913,isolated)).started,false);
  assert.equal(JSON.parse(await fs.readFile(file,"utf8")).status,"awaiting_approval");
  console.log("OK recovery: pre-send failure only, same topic, recent publication, concurrent and replay protection");

  const states = await Promise.all((await fs.readdir(options.stateDir)).filter(n=>n.endsWith(".json")).map(async name => JSON.parse(await fs.readFile(path.join(options.stateDir, name), "utf8"))));
  assert.ok(states.some(state => state.status === "awaiting_approval"));
  assert.ok(states.some(state => state.status === "needs_revision" && state.deliveredParts === 0));
  console.log("OK announce-discussion-selftest: twenty bounded RU/HY pairs, exact final question hash + semantic review provenance required, no unreviewed/legacy delivery, whole-pair chunks, successful-publication/admin-group-only gates, durable dedup and partial failure without retry");
} finally { await fs.rm(root, { recursive: true, force: true }); }
