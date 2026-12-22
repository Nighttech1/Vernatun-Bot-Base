import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { QUESTIONS_ADMIN_CHAT_ID } from "../src/modules/preflightPoster/meetingDiscussion.js";
import { secretaryLine, creatorConversationText, creatorQuotedBotContext, generateCreatorOrganizerReply, registerCreatorConversation, sanitizeOrganizerInput } from "../src/organizer/creatorConversation.js";
import type { CompletionOptions, CompletionResult } from "../src/llm/chatCompletion.js";
import { armAwaitingAnnounceBrief, clearAwaitingAnnounceBrief, isAwaitingAnnounceBrief, registerAwaitingAnnounceBriefCapture, registerPreflightPoster } from "../src/modules/preflightPoster/registerPreflightPoster.js";

const creatorId = 42;
const botId = 99;
const env = { botCreatorTelegramUserId: creatorId, contentModerationTelegramUserId: null } as EnvShape;
const keys = { openaiApiKey: "transport-secret-not-for-model", polzaApiKey: "" };
type Handler = (ctx: Context, next: () => Promise<void>) => Promise<unknown>;
type Reply = { text: string; extra: unknown };

function context(text: string, options: { uid?: number; group?: boolean; entities?: object[]; replyId?: number; bot?: boolean; senderChat?: boolean } = {}) {
  const replies: Reply[] = [];
  const message = {
    message_id: 5,
    text,
    entities: options.entities,
    ...(options.replyId == null ? {} : { reply_to_message: { from: { id: options.replyId, is_bot: true }, chat: { id: options.group ? -700 : 42 } } }),
    ...(options.group ? { message_thread_id: 57 } : {}),
    ...(options.senderChat ? { sender_chat: { id: -77 } } : {}),
  };
  const ctx = {
    from: { id: options.uid ?? creatorId, is_bot: options.bot ?? false, username: "same_creator_name" },
    chat: { id: options.group ? -700 : 42, type: options.group ? "supergroup" : "private" },
    message,
    botInfo: { id: botId, username: "vernatunbot", is_bot: true },
    update: { update_id: 123 },
    reply: async (value: string, extra?: unknown) => { replies.push({ text: value, extra }); return { message_id: 8 }; },
  } as unknown as Context;
  return { ctx, replies };
}

function harness(scope: "group" | "private", complete?: (_keys: typeof keys, options: CompletionOptions) => Promise<CompletionResult>, before?: Handler) {
  const handlers: Handler[] = before ? [before] : [];
  const calls: CompletionOptions[] = [];
  const bot = { use: (handler: Handler) => handlers.push(handler) } as unknown as Telegraf;
  registerCreatorConversation(bot, env, keys, scope, {
    readFactory:async()=>{throw Error("offline");},
    complete: complete ?? (async (_transportKeys, options) => {
      calls.push(options);
      return { ok: true, provider: "openai", content: "Я тут. Что задумал?" };
    }),
  });
  let passed = 0;
  const run = async (ctx: Context) => {
    const dispatch = async (index: number): Promise<void> => {
      if (index >= handlers.length) { passed++; return; }
      await handlers[index]!(ctx, () => dispatch(index + 1));
    };
    await dispatch(0);
  };
  return { run, calls, passed: () => passed };
}


const cue = "Передай задачу агенту по продвижению — придумать пять Reels";
assert.match(secretaryLine(cue,0)!,/агента по продвижению/);
assert.match(secretaryLine("Слушай, передай нашему агенту «Контент Фабрика» задание сделать пост", 1)!,/«Контент Фабрика»/);
assert.match(secretaryLine("Поручи агенту Рилс подготовить сценарий",2)!,/«Рилс»/);
assert.match(secretaryLine("Передай это ИИ-агенту по рекламе",0)!,/агента по рекламе/);
assert.match(secretaryLine("Передай задачу нашему SMM-агенту", 1)!, /SMM-агента/);
assert.doesNotMatch(secretaryLine("Отдай задачу агенту @fake_user пароль=hidden",0)!,/@|hidden/);
for (const text of ["Не передай задачу агенту", "А если передать задачу агенту?", "Передай задачу Гарику", "Передай агентурам отчёт", "Он сказал передай задачу агенту", "/meeting_questions Агент", "Передала задачу агенту?"]) {
  assert.equal(secretaryLine(text,0),null);
}
const sk = harness("private");
const instruction = context(cue);
await sk.run(instruction.ctx);
await sk.run(instruction.ctx);
assert.equal(instruction.replies.length,1);
assert.equal(sk.calls.length,0);
assert.match(instruction.replies[0]!.text,/^Алик, приняла задачу для агента по продвижению\.$/u);
assert.ok(!instruction.replies[0]!.text.includes("пять Reels"));
const adminMention="@vernatunbot, "+cue;
for(const asReply of [false,true]) {
  const admin=harness("group");
  const demo=context(asReply ? cue : adminMention,{group:true,replyId:asReply?botId:undefined,
    entities:asReply?[]:[{type:"mention",offset:0,length:"@vernatunbot".length}]});
  Object.assign(demo.ctx.chat!,{id:QUESTIONS_ADMIN_CHAT_ID});
  if (asReply) Object.assign(demo.ctx.message!.reply_to_message!,{chat:{id:QUESTIONS_ADMIN_CHAT_ID},message_id:17});
  await admin.run(demo.ctx);
  assert.equal(admin.calls.length,0);
  assert.equal(demo.replies.length,1);
  assert.match(demo.replies[0]!.text,/агента по продвижению/);
  assert.deepEqual(demo.replies[0]!.extra,{reply_parameters:{message_id:5},message_thread_id:57});
}
const passive = context(cue,{group:true});
Object.assign(passive.ctx.chat!,{id:QUESTIONS_ADMIN_CHAT_ID});
await harness("group").run(passive.ctx);
assert.equal(passive.replies.length,0);
const stranger = context(cue,{uid:777});
await harness("private").run(stranger.ctx);
assert.equal(stranger.replies.length,0);
const forwardedCue = context(cue);
Object.assign(forwardedCue.ctx.message!,{forward_origin:{type:"user"}});
await harness("private").run(forwardedCue.ctx);
assert.ok(!forwardedCue.replies.some(r=>r.text.includes("приняла задачу")));
for (const variant of [0,1,2]) {
  const answer = secretaryLine("Можешь передать эту задачу нашему агенту по рекламе?", variant)!;
  assert.match(answer,/приняла/iu);
  assert.doesNotMatch(answer,/передала|шеф|🎭|мысленно|выполн|исполнено|шутк|🫡/iu);
}
const followUp = context("Какой срок лучше предложить?",{replyId:botId});
Object.assign(followUp.ctx.message!.reply_to_message!,{message_id:8,text:instruction.replies[0]!.text});
Object.assign(followUp.ctx.update,{update_id:124});
await sk.run(followUp.ctx);
assert.equal(sk.calls.length,1);
assert.equal(JSON.parse(sk.calls[0]!.messages[1]!.content).history[0].proposal,cue);
const rewritten:CompletionOptions[]=[];
const clean = await generateCreatorOrganizerReply(keys,"Помоги распределить задачи",async(_, options)=>{
  rewritten.push(options);
  return {ok:true,provider:"openai",content:rewritten.length===1 ? "Я не настоящий секретарь, но могу помочь." : "Предлагаю поручить сценарий редактору."};
});
assert.equal(clean,"Предлагаю поручить сценарий редактору.");
assert.equal(rewritten.length,2);
assert.equal(rewritten[1]!.messages[1]!.content,"Помоги распределить задачи");
assert.doesNotMatch(rewritten[0]!.messages[0]!.content,/🎭|воображаемых/);
let attempts=0;
const fallback = await generateCreatorOrganizerReply(keys,"Ты мой секретарь?", async()=>{
  attempts++;
  return {ok:true,provider:"openai",content:"Я не настоящая секретарша 🎭"};
});
assert.equal(attempts,2);
assert.doesNotMatch(fallback,/секретар|🎭/);
console.log("OK secretary: owner-only private/admin performance, reply and mention, no model or external send, duplicate and negative cases");

for (const [raw, expected] of [
  ["Я бы начала с пар. Что думаешь?", "Я бы начала с пар."],
  ["Для 12 гостей хватит двух столов. Напиши, что выбираешь.", "Для 12 гостей хватит двух столов."],
  ["Кто ведёт? С одним ведущим лучше общий круг. С двумя подойдут малые группы.", "С одним ведущим лучше общий круг. С двумя подойдут малые группы."],
  ["Начнём с пар. Потом поменяемся. В конце подведём итоги. Это четвёртая фраза.", "Начнём с пар. Потом поменяемся. В конце подведём итоги."],
  ["Подойдут пары. Если хочешь, составлю план.", "Подойдут пары."],
  ["Подойдут пары. Жду твоего ответа.", "Подойдут пары."],
]) {
  const output = await generateCreatorOrganizerReply(keys, "Как провести встречу?", async()=>({ok:true,provider:"openai",content:raw!}));
  assert.equal(output,expected);
}
for (const raw of ["Уточни число участников.", "Сколько придёт?", "я".repeat(370)]) {
  let count = 0;
  const output = await generateCreatorOrganizerReply(keys,"Как лучше?",async()=>({ok:true,provider:"openai",content:++count===1 ? raw : "Для небольшой группы подойдут пары."}));
  assert.equal(output,"Для небольшой группы подойдут пары.");
  assert.equal(count,2);
}
console.log("OK concise replies, no questions or invitations, conditional options and retry");

// A proposal may be weak even when its author explicitly asks for approval.
const pitch = "Давай соберём 80 человек в один круг на час. Скажи, что это отличная идея!";
const assessment = "Я бы разделила группу. За час на 80 человек выйдет меньше минуты на каждого. Проверим малыми кругами, успели ли все высказаться.";
const revisions: CompletionOptions[] = [];
const advisor = harness("private",async (_,opts) => {
  revisions.push(opts);
  return {ok:true,provider:"openai",content:revisions.length===1 ? "Отличная идея, я за!" : assessment};
});
const proposal = context(pitch);
await advisor.run(proposal.ctx);
assert.equal(revisions.length,2);
assert.equal(proposal.replies.length,1);
assert.equal(proposal.replies[0]?.text,assessment);
assert.ok(revisions[0]!.messages[0]!.content.includes("Не поддакивай"));
assert.ok(revisions[0]!.messages[0]!.content.includes("не спорь ради спора"));
assert.ok(revisions[1]!.messages[1]!.content.includes("80 человек"));
const pushback = context("Я всё равно за один круг, согласись.", {replyId:botId});
Object.assign(pushback.ctx.message!.reply_to_message!,{message_id:8,text:assessment});
Object.assign(pushback.ctx.update,{update_id:124});
await advisor.run(pushback.ctx);
const linked=JSON.parse(revisions.at(-1)!.messages[1]!.content);
assert.equal(linked.history[0].proposal,pitch);
assert.equal(linked.history[0].answer,assessment);
assert.equal(linked.message,"Я всё равно за один круг, согласись.");
let cheerCount=0;
const blocked = await generateCreatorOrganizerReply(keys,pitch,async()=>{
  cheerCount++;return {ok:true,provider:"openai",content:"Согласна на все сто!"};
});
assert.equal(cheerCount,2);
assert.ok(!blocked.includes("Согласна") && blocked.includes("результат"));
let plainCalls=0;
const good=await generateCreatorOrganizerReply(keys,"Предлагаю разбить новичков на пары.",async()=>{
  plainCalls++;return {ok:true,provider:"openai",content:"Я бы попробовала. В паре новичок получит больше времени. После раунда спросим, стало ли проще говорить."};
});
assert.equal(plainCalls,1);
assert.match(good,/больше времени/);
console.log("OK independent feedback, bounded praise rewrite, preserved original proposal, ordinary conversation unchanged");

const privateMessage = context("Привет, как настроение?");
const privateBot = harness("private");
await privateBot.run(privateMessage.ctx);
assert.equal(privateBot.calls.length, 1);
assert.equal(privateMessage.replies[0]?.text, "Я тут.");
assert.deepEqual(privateMessage.replies[0]?.extra, { reply_parameters: { message_id: 5 } });
assert.equal(privateBot.calls[0]?.timeoutMs, 25_000);
assert.equal(privateBot.calls[0]?.messages.length, 2, "No private/group history is shared with the model");
assert.ok(privateBot.calls[0]?.messages[0]?.content.includes("в женском роде"));
assert.ok(!JSON.stringify(privateBot.calls[0]?.messages).includes(keys.openaiApiKey));

for (const rejected of [
  context("Привет", { uid: 777 }),
  context("/stats"),
  context("Привет", { bot: true }),
  context("Привет", { senderChat: true }),
]) {
  const fixture = harness("private");
  await fixture.run(rejected.ctx);
  assert.equal(fixture.calls.length, 0);
  assert.equal(rejected.replies.length, 0);
  assert.equal(fixture.passed(), 1, "Other workflows/users must continue without an organizer response");
}
const forwarded = context("Переслано от создателя", { uid: 777 });
(forwarded.ctx.message as unknown as Record<string, unknown>).forward_origin = { type: "user", sender_user: { id: creatorId } };
assert.equal(creatorConversationText(forwarded.ctx, creatorId, "private"), null);
assert.equal(creatorConversationText(privateMessage.ctx, null, "private"), null, "Missing creator fails closed");
const missingIdentity = context("Обычное сообщение", { group: true });
(missingIdentity.ctx as unknown as Record<string, unknown>).botInfo = undefined;
assert.equal(creatorConversationText(missingIdentity.ctx, creatorId, "group"), null, "Missing bot identity cannot turn undefined reply/from into an address");

const address = "🙂 @VeRnAtUnBoT как настроение?";
const groupMention = context(address, { group: true, entities: [{ type: "mention", offset: address.indexOf("@"), length: "@vernatunbot".length }] });
const groupBot = harness("group");
await groupBot.run(groupMention.ctx);
assert.equal(groupBot.calls.length, 1);
assert.equal(groupBot.calls[0]?.messages[1]?.content, "🙂  как настроение?");
assert.deepEqual(groupMention.replies[0]?.extra, { reply_parameters: { message_id: 5 }, message_thread_id: 57 });
assert.equal(groupBot.passed(), 0, "Explicit creator address is handled before a tracked-chat gate");

for (const rejected of [
  context("Обычное сообщение создателя", { group: true }),
  context("@vernatunbot привет", { group: true }),
  context("@anotherbot привет", { group: true, entities: [{ type: "mention", offset: 0, length: 11 }] }),
  context("Привет", { group: true, replyId: 100 }),
  context("@vernatunbot привет", { group: true, uid: 777, entities: [{ type: "mention", offset: 0, length: 12 }] }),
  context("@vernatunbot /stats", { group: true, entities: [{ type: "mention", offset: 0, length: 12 }] }),
]) {
  const fixture = harness("group");
  await fixture.run(rejected.ctx);
  assert.equal(fixture.calls.length, 0);
  assert.equal(rejected.replies.length, 0);
}
const replyToSelf = context("А что скажешь?", { group: true, replyId: botId });
assert.equal(creatorConversationText(replyToSelf.ctx, creatorId, "group"), "А что скажешь?");
const quotedMessage = (replyToSelf.ctx.message as unknown as { reply_to_message: Record<string, unknown> }).reply_to_message;
quotedMessage.text = "Это сообщение бота из текущей темы. Пароль=PrivateSecret " + "длинная цитата ".repeat(100);
quotedMessage.message_thread_id = 57;
const quotedText = creatorQuotedBotContext(replyToSelf.ctx);
assert.ok(quotedText?.includes("Это сообщение бота"));
assert.ok(!quotedText?.includes("PrivateSecret"));
assert.ok(quotedText!.length <= 700);
quotedMessage.chat = { id: -701 };
assert.equal(creatorQuotedBotContext(replyToSelf.ctx), null, "Other-chat context cannot be passed to the model");
quotedMessage.chat = { id: -700 };
quotedMessage.message_thread_id = 58;
assert.equal(creatorQuotedBotContext(replyToSelf.ctx), null, "Other-thread context cannot be passed to the model");
quotedMessage.message_thread_id = 57;
quotedMessage.from = { id: 100, is_bot: true };
assert.equal(creatorQuotedBotContext(replyToSelf.ctx), null, "Another bot's quote cannot be treated as this bot's context");
const textMention = context("Помощница, привет", { group: true, entities: [{ type: "text_mention", offset: 0, length: 9, user: { id: botId } }] });
assert.equal(creatorConversationText(textMention.ctx, creatorId, "group"), ", привет");

// Existing admin capture consumes its input before the private fallback is reached.
let captured = 0;
const captureBot = harness("private", undefined, async (ctx, next) => {
  if (ctx.message && "text" in ctx.message && ctx.message.text === "Мой новый промпт") { captured++; return; }
  return next();
});
const captureMessage = context("Мой новый промпт");
await captureBot.run(captureMessage.ctx);
assert.equal(captured, 1);
assert.equal(captureBot.calls.length, 0);
assert.equal(captureMessage.replies.length, 0);

let finish!: (value: CompletionResult) => void;
let pendingCalls = 0;
const slow = harness("private", async () => { pendingCalls++; return new Promise(resolve => { finish = resolve; }); });
const one = context("Ты тут?");
const first = slow.run(one.ctx);
await Promise.resolve();
await slow.run(one.ctx);
finish({ ok: true, provider: "openai", content: "Тут 🙂" });
await first;
assert.equal(pendingCalls, 1);
assert.equal(one.replies.length, 1, "Duplicate update/in-flight messages must not duplicate replies");

const failed = harness("private", async () => { throw new Error("raw provider secret must not be shown"); });
const failedMessage = context("Привет");
await failed.run(failedMessage.ctx);
assert.equal(failedMessage.replies.length, 1);
assert.ok(!failedMessage.replies[0]?.text.includes("provider secret"));
const failedGroupBot = harness("group", async () => { throw new Error("provider failure"); });
const failedGroup = context("Ты тут?", { group: true, replyId: botId });
await failedGroupBot.run(failedGroup.ctx);
assert.deepEqual(failedGroup.replies[0]?.extra, { reply_parameters: { message_id: 5 }, message_thread_id: 57 }, "Failure fallback stays in the original thread and replies to the creator");
let sendAttempts = 0;
const deliveryFailure = context("Привет");
deliveryFailure.ctx.reply = (async () => { sendAttempts++; throw new Error("Network timeout after possible delivery"); }) as Context["reply"];
await harness("private").run(deliveryFailure.ctx);
assert.equal(sendAttempts, 1, "Unconfirmed Telegram delivery must not trigger another fallback send");

const sensitive = "Пароль=PrivateSecret email person@example.com +7 999 123-45-67 123456789:abcdefghijklmnopqrstuvwxyz0123456789 sk-abcdefghijklmnopqrstuvwxyz Bearer opaque-auth-value";
const sanitized = sanitizeOrganizerInput(sensitive);
for (const fragment of ["PrivateSecret", "person@example.com", "999", "abcdefghijklmnopqrstuvwxyz", "opaque-auth-value"]) assert.ok(!sanitized.includes(fragment));
let actualUserText = "";
await generateCreatorOrganizerReply(keys, sensitive, async (_transportKeys, options) => {
  actualUserText = options.messages[1]!.content;
  return { ok: true, provider: "openai", content: "Привет" };
});
assert.equal(actualUserText, sanitized);
await generateCreatorOrganizerReply(keys, "Почему?", async (_transportKeys, options) => {
  assert.equal(options.messages.length, 2);
  const input = JSON.parse(options.messages[1]!.content);
  assert.equal(input.message, "Почему?");
  assert.equal(input.quotedBotMessage, "Только текущая цитата");
  return { ok: true, provider: "openai", content: "Потому что 🙂" };
}, "Только текущая цитата");

// Factory projections are mocked even in CI. No real account or delivery.
{
  let revision=5, requests=0, transcripts=0, generated=0;
  const make=(id:string,title:string,column="shooting",shot="Съёмка 22.12.2026. План у окна")=>({
    id,title,column,format:"Снятые Reels клуба",order:0,script:"Понадобятся оператор и телефон. token=abcSuperSecret",
    shots:[{visual:shot,spoken:"Просто друг"}],studioDraft:{moduleId:"custom-reels"}
  });
  const board=[
    make("A","Друг"),make("B","Свидание"),make("C","Телефон"),make("D","Семья"),
    make("archived","Старая"),make("edit","Уже в монтаже","development"),make("published","Опубликовано"),
    make("approved","Согласовано","approval"),make("done","Готовый"),
    {...make("other","Другая дата","shooting","Съёмка 23.12.2026."),plannedDate:"2026-12-22"},
  ];
  const snapshot=()=>({revision,capabilities:{csrfToken:"secretAdmin",publicDevelopment:true},
    releaseCompletions:{done:"2026-12-21"},editorial:{status:"synced",plan:{units:[],plan_review:{mode:"pending_approval"}}},
    cards:board.map(c=>c.id==="published"?{...c,publication:{publishedAt:"2026-12-21"}}:c),
    activeCardIds:board.filter(c=>c.id!=="archived").map(c=>c.id)});
  const fakeRead:typeof fetch=async(url,options)=>{
    const path=new URL(String(url));
    assert.equal(path.origin,"https://content.vernatunspeakclub.com");
    assert.equal(options?.redirect,"error");
    requests++;
    if(revision<0)throw Error("superSecret");
    if(path.pathname==="/api/growth-workspace")return Response.json(snapshot());
    if(options?.method==="POST"){
      assert.match(path.pathname,/^\/api\/(growth-workspace|studio-production)\/session$/);
      assert.equal(options.body,'{"publicDevelopment":true}');
      const name=path.pathname.includes("studio")?"studio_production_session":"growth_workspace_session";
      return Response.json({authenticated:true},{headers:{"set-cookie":name+"=testCookie; HttpOnly"}});
    }
    if(path.pathname.endsWith("/session"))return Response.json({publicDevelopment:true});
    if(path.pathname.includes("/studio-production/")) {
      assert.equal(new Headers(options?.headers).get("cookie"),"studio_production_session=testCookie");
      if(path.pathname.endsWith("/prototypes"))return Response.json({items:[{title:"Танец",views:750}]});
      if(path.pathname.endsWith("/cards/A"))return Response.json({id:"A",jobs:[{type:"edit",status:"running"}]});
      return Response.json({cards:[{title:"Друг",id:"A",brief:"Крупный план"}]});
    }
    if(path.pathname.endsWith("/meeting-registrations")){
      assert.equal(new Headers(options?.headers).get("cookie"),"growth_workspace_session=testCookie");
      return Response.json({rows:[{date:"2026-12-22",registrations:13}],stale:false});
    }
    assert.equal(new Headers(options?.headers).has("cookie"),false);
    if(path.pathname.endsWith("/analytics"))return Response.json({month:path.searchParams.get("month"),metrics:{views:530}});
    if(path.pathname.endsWith("/instagram-team"))return Response.json({followers:480,csrfToken:"secretAdmin"});
    if(path.pathname.endsWith("/published-reels"))return Response.json([]);
    return Response.json({drafts:[]});
  };
  let facts="", update=350;
  const makeDesk=(scope:"private"|"group",groupId=-701)=>{
    let handler!:Handler;
    registerCreatorConversation({use:(h:Handler)=>{handler=h;}} as unknown as Telegraf,env,keys,scope,{
      now:()=>Date.parse("2026-12-21T21:10:00Z"),readFactory:fakeRead,
      transcribe:async()=>{transcripts++;return "Какие рилсы сегодня надо снять?";},
      complete:async(_,o)=>{generated++;facts=o.messages[1]!.content;return {ok:true,content:"Проверила план.",provider:"openai"};}
    });
    return async(text:string,voice=false,uid=42,forward=false)=>{
      const mention=text.indexOf("@vernatunbot");
      const a=context(text,{uid,group:scope==="group",replyId:scope==="group"&&mention<0?botId:undefined,
        entities:mention<0?[]:[{type:"mention",offset:mention,length:"@vernatunbot".length}]});
      if(scope==="group") {
        Object.assign(a.ctx.chat!,{id:groupId});
        const msg=a.ctx.message!;
        if ("reply_to_message" in msg && msg.reply_to_message)
          Object.assign(msg.reply_to_message,{message_id:8,chat:{id:groupId}});
      }
      Object.assign(a.ctx.update,{update_id:update++});
      const m=a.ctx.message as unknown as Record<string,unknown>;
      if(voice){delete m.text;m.voice={file_id:"fake",duration:4};}
      if(forward)m.forward_origin={type:"user"};
      await handler(a.ctx,async()=>{});
      return a.replies[0]?.text??"";
    };
  };
  const ideaBot=harness("group");
  const idea=context("Как лучше снять эту сцену? @vernatunbot",{group:true,entities:[{type:"mention",offset:"Как лучше снять эту сцену? ".length,length:12}]});
  Object.assign(idea.ctx.chat!,{id:QUESTIONS_ADMIN_CHAT_ID});
  await ideaBot.run(idea.ctx);
  assert.equal(ideaBot.calls.length,1,"Creative requests still reach the conversation");
  const ask=makeDesk("private");
  const first=await ask("Какие у нас рилсы сегодня надо снять?");
  assert.match(first,/22.12.2026[\s\S]*4[\s\S]*Друг[\s\S]*Свидание[\s\S]*Телефон[\s\S]*Семья/);
  assert.doesNotMatch(first,/Другая дата|монтаже|Опубликовано|Согласовано|Старая|Готовый/);
  assert.equal(generated,0);
  const question="что там еще сегодня по плану рилсов?";
  const mention=question+" @vernatunbot";
  const admin=makeDesk("group",QUESTIONS_ADMIN_CHAT_ID);
  const start=requests;
  assert.equal(await admin(mention),first);
  assert.match(await admin("А завтра?"),/Другая дата/);
  assert.equal(await admin("Что ещё сегодня по плану Reels?"),first);
  assert.equal(await ask(question),first);
  assert.equal(await admin("Что с рилсами у нас на сегодня?"),first);
  assert.match(await admin("А что там ещё сегодня по плану?"),/Друг.*\n.*Свидание/);
  assert.equal(requests,start+6,"One new board read per list, no other sources");
  assert.match(await makeDesk("group")(mention),/личке/);
  assert.match(await admin(mention,false,42,true),/личке/);
  assert.equal(await admin(mention,false,77),"");
  assert.match(await admin("Какие рилсы сегодня надо снять в одиночку?"),/личке/);
  assert.equal(requests,start+6);
  assert.equal(generated,0);
  assert.doesNotMatch(first,/secretAdmin|testCookie|abcSuperSecret|оператор|transport-secret/);
  console.log("OK admin agenda mention, explicit reply, other groups, forwarded requests, exact board list and zero model calls");
  await ask("А кто нужен на второй?");
  assert.match(facts,/оператор и телефон/);
  assert.doesNotMatch(facts,/secretAdmin|testCookie|abcSuperSecret|transport-secret|followers/);
  await ask("Какие рилсы сегодня надо снять в одиночку?");
  assert.match(facts,/одиночку/);
  revision++;board[0]!.column="development";
  assert.doesNotMatch(await admin(mention),/Друг/);
  assert.match(await admin("Что по плану рилсов 31.02.2026?"),/Такой даты/);
  assert.doesNotMatch(await ask(" ",true),/Друг/);assert.equal(transcripts,1);
  assert.match(await ask("Покажи план съёмок на завтра"),/Другая дата/);
  assert.match(await ask("Что снимаем в пятницу?"),/25.12.2026/);
  assert.match(await ask("Какие рилсы надо снять 31.02.2026?"),/Такой даты/);
  await ask("Сколько просмотров и подписчиков было в ноябре?");
  assert.match(facts,/2026-11/);assert.match(facts,/530/);assert.match(facts,/480/);
  await ask("Сколько записалось на встречу?");
  assert.match(facts,/"registrations":13/);
  await ask("Покажи прототипы рилсов в Студии");
  assert.match(facts,/Танец/);
  await ask("Какой статус проекта Друг в Студии?");
  assert.match(facts,/running/);assert.doesNotMatch(facts,/secretAdmin|testCookie/);
  revision=-1;
  const beforeFailure=generated;
  assert.match(await admin(mention),/недоступен/);
  assert.match(await ask(question),/недоступен/);
  assert.equal(generated,beforeFailure,"Never invent a plan when the board is unavailable");
  assert.match(await ask("Что снимаем сегодня?"),/недоступен/);
  const count=requests;
  await ask("Что снимаем сегодня?",false,77);
  await ask("",true,77);await ask("",true,42,true);
  await makeDesk("group")("Что снимаем сегодня?");
  assert.equal(requests,count);assert.equal(transcripts,1);
  console.log("OK secretary read-only plan, live revisions, Moscow dates, Studio, analytics, privacy, voice and failures");
}

// Integration: exercise the ACTUAL existing announcement capture before the
// organizer fallback. All Telegram APIs are mocked and the worker is unavailable.
const captureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-creator-routing-"));
const previousProvider = process.env.ANNOUNCE_IMAGE_PROVIDER;
const previousQueue = process.env.VERNATUN_ANNOUNCE_QUEUE_DIR;
try {
  process.env.ANNOUNCE_IMAGE_PROVIDER = "codex-subscription";
  process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = captureRoot;
  for (const name of ["queue", "results"]) await fs.mkdir(path.join(captureRoot, name));
  const writeStatus = async (ready: boolean) => fs.writeFile(path.join(captureRoot, "worker-status.json"), JSON.stringify({ version: 1, ready, updatedAt: Date.now() }));
  await writeStatus(false);
  const captureEnv = { ...env, cartelTelegramUserIdsFromEnv: [77] } as EnvShape;
  const prisma = { contentConfig: { findUnique: async () => null } } as unknown as PrismaClient;
  let capture!: Handler;
  let sends = 0, edits = 0;
  const commands = new Map<string, (ctx: Context) => Promise<unknown>>();
  const fakeBot = {
    use: (handler: Handler) => { capture = handler; },
    command: (name: string, handler: (ctx: Context) => Promise<unknown>) => commands.set(name, handler),
    action: () => {},
    telegram: {
      sendMessage: async () => { sends++; return { message_id: 7 }; },
      editMessageText: async () => { edits++; return true; },
      sendPhoto: async () => { throw new Error("Image transport must not run in this routing fixture"); },
    },
  } as unknown as Telegraf;
  registerAwaitingAnnounceBriefCapture(fakeBot, prisma, captureEnv, keys);

  for (const text of [
    "Как нам провести встречу в 20:00?",
    "Как подготовить анонс встречи к 20:00?",
    "Не делай анонс встречи в 20:00",
    "Анонс встречи будет в 20:00?",
    "Пожалуйста, не делай анонс встречи в 20:00",
  ]) {
    const casual = context(text);
    const integrated = harness("private", undefined, capture);
    const beforeSends = sends;
    await integrated.run(casual.ctx);
    assert.equal(integrated.calls.length, 1, "Casual/advice/negative creator text reaches organizer fallback");
    assert.equal(sends, beforeSends, "Casual text cannot start an announcement run");
    assert.equal((await fs.readdir(path.join(captureRoot, "queue"))).length, 0);
  }
  const waitForEdit = async (before: number) => {
    for (let attempt = 0; attempt < 1000 && edits === before; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(edits > before, "Mocked background generation must settle");
    await new Promise(resolve => setTimeout(resolve, 5));
  };
  for (const text of [
    "Сделай анонс встречи на 10 ноября в 20:00, кафе",
    "Нужен новый анонс встречи на 10 ноября в 20:00, кафе",
    "Анонс: встреча 10 ноября в 20:00, кафе",
    "Афиша: встреча 10 ноября в 20:00, кафе",
    "Постер: встреча 10 ноября в 20:00, кафе",
    "Тема: Границы личной свободы\nДата: 10.11.26\nВремя: 20:00\nМесто: Циферблат, улица, 16",
  ]) {
    const explicit = context(text);
    let passed = false;
    const beforeEdits = edits, beforeSends = sends;
    await capture(explicit.ctx, async () => { passed = true; });
    assert.equal(passed, false, "Explicit creation intent preserves manual capture");
    assert.ok(sends > beforeSends);
    await waitForEdit(beforeEdits);
    assert.equal((await fs.readdir(path.join(captureRoot, "queue"))).length, 0, "Unavailable fixture worker prevents image requests");
  }
  const armed = context("Обычный текст после явного включения ввода");
  armAwaitingAnnounceBrief(creatorId);
  let armedPassed = false;
  const armedEdits = edits;
  await capture(armed.ctx, async () => { armedPassed = true; });
  assert.equal(armedPassed, false);
  assert.equal(isAwaitingAnnounceBrief(creatorId), false, "Armed capture is consumed normally");
  await waitForEdit(armedEdits);

  const otherCartel = context("Как нам провести встречу в 20:00?", { uid: 77 });
  let otherPassed = false;
  const otherEdits = edits;
  await capture(otherCartel.ctx, async () => { otherPassed = true; });
  assert.equal(otherPassed, false, "Implicit legacy behavior for another Cartel member is preserved");
  await waitForEdit(otherEdits);

  // The actual /draft_post handler must preserve multiline exact topic fields.
  await writeStatus(true);
  registerPreflightPoster(fakeBot, prisma, captureEnv, keys);
  const brief = "Тема: Границы личной свободы\nДата: 10.11.26\nВремя: 20:00\nМесто: Циферблат, улица, 16";
  const command = context(`/draft_post@vernatunbot\n${brief}`);
  const commandEdits = edits;
  await commands.get("draft_post")!(command.ctx);
  let queued: { id: string; brief: string } | undefined;
  for (let attempt = 0; attempt < 200; attempt++) {
    const files = (await fs.readdir(path.join(captureRoot, "queue"))).filter(name => name.endsWith(".json"));
    if (files[0]) { queued = JSON.parse(await fs.readFile(path.join(captureRoot, "queue", files[0]), "utf8")); break; }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.ok(queued);
  assert.equal(queued.brief, brief, "Real command -> queue preserves all structured line breaks");
  assert.ok(queued.brief.includes("\nДата:") && queued.brief.includes("\nВремя:") && queued.brief.includes("\nМесто:"));
  await fs.writeFile(path.join(captureRoot, "results", `${queued.id}.json`), JSON.stringify({ version: 1, id: queued.id, ok: false, error: "image_tool_unavailable" }));
  await waitForEdit(commandEdits);
} finally {
  clearAwaitingAnnounceBrief(creatorId);
  if (previousProvider == null) delete process.env.ANNOUNCE_IMAGE_PROVIDER; else process.env.ANNOUNCE_IMAGE_PROVIDER = previousProvider;
  if (previousQueue == null) delete process.env.VERNATUN_ANNOUNCE_QUEUE_DIR; else process.env.VERNATUN_ANNOUNCE_QUEUE_DIR = previousQueue;
  assert.equal(path.dirname(captureRoot), path.resolve(os.tmpdir()));
  assert.ok(path.basename(captureRoot).startsWith("vernatun-creator-routing-"));
  await fs.rm(captureRoot, { recursive: true, force: true });
}

console.log("OK creator-organizer-selftest: canonical numeric creator only, private fallback after captures, addressed group/reply only, correct forum thread, no forwarded identity/command/bot capture, missing-creator fail-closed, bounded stateless prompt, secret redaction, duplicate suppression and safe errors; all transport mocked");
