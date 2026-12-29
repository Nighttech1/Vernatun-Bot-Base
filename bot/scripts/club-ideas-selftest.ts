import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clubIdeas } from "../src/organizer/creatorConversation.js";
import { QUESTIONS_ADMIN_CHAT_ID as admin } from "../src/modules/preflightPoster/meetingDiscussion.js";
const dir = await fs.mkdtemp(path.join(os.tmpdir(),"vernatun-ideas-"));
try {
  const sent:string[] = [], prompts:string[] = [], briefs:string[] = [];
  const file=path.join(dir,"club-ideas-v1.json");
  await fs.writeFile(file, JSON.stringify([{day:"2026-12-19",root:8,text:"Старый квест в зале",turns:[]}]));
  let generated="";
  const sample=(n:number)=>"Новая идея "+n+". В сторис для тех, кто стесняется говорить по-армянски, покажем путь к записи в клуб. Посчитаем, сколько новичков пришло из сторис.";
  let ms = Date.parse("2026-12-20T05:59Z"), id = 10, offline = false;
  const bot:any = {telegram:{sendMessage:async (chat:number,text:string) => {
    assert.equal(chat,admin); sent.push(text); return {message_id:++id};
  }}};
  const start = () => clubIdeas(bot,{} as any,async (_,opts) => {
    const data = JSON.parse(opts.messages.at(-1)!.content);
    prompts.push(opts.messages.at(-1)!.content);
    const system = opts.messages[0]!.content;
    briefs.push(system);
    if(offline) throw Error("hidden_token");
    return {ok:true,provider:"openai",content:data.question ? "Реплика " + id + ". Что скажете?" :
      (generated || sample(id))};
  },dir,()=>ms);
  const first = start();
  await first.tick(); assert.equal(sent.length,0);
  ms+=60000;
  await Promise.all([first.tick(),first.tick()]);
  const next = start();
  await next.tick(); assert.equal(sent.length,1);
  assert.ok(sent[0]!.endsWith(sample(10)));
  assert.match(briefs[0]!,/привлечение новых участников/);
  assert.match(briefs[0]!,/Исключи проведение встречи/);
  assert.ok(!briefs[0]!.includes("Не поддакивай"));
  assert.deepEqual(JSON.parse(prompts[0]!).previous,[]);
  function ctx(mid:number,parent:number,chat=admin,question="Как пригласить вдвоём?") {
    return {chat:{id:chat,type:"supergroup"},from:{id:42},botInfo:{id:9},
      message:{message_id:mid,text:question,reply_to_message:{message_id:parent,chat:{id:chat},from:{id:9}}},
      reply:async(text:string,extra:any)=>{assert.equal(extra.reply_parameters.message_id,mid);sent.push(text);return {message_id:++id};}} as any;
  }
  assert.equal(await next.handle(ctx(41,11,-70)),false);
  assert.equal(await next.handle(ctx(41,12)),false);
  const other=ctx(41,11);other.message.is_topic_message=true;other.message.message_thread_id=91;
  assert.equal(await next.handle(other),false);
  const unrelated=ctx(41,11);delete unrelated.message.reply_to_message;
  assert.equal(await next.handle(unrelated),false);
  await Promise.all([next.handle(ctx(42,11)),next.handle(ctx(42,11))]);
  assert.equal(sent.length,2);
  for(const phrase of ["Не поддакивай","наблюдаемым критерием","к собственным идеям","привлечение новичков"])
    assert.ok(briefs.at(-1)!.includes(phrase));
  await start().handle(ctx(43,12,admin,"А без бюджета? пароль: abc123"));
  assert.ok(prompts.at(-1)!.includes("вдвоём") && prompts.at(-1)!.includes("Новая идея 10"));
  assert.ok(!prompts.at(-1)!.includes("abc123"));
  ms+=86400000;
  await next.tick();
  assert.ok(!prompts.at(-1)!.includes("вдвоём"));
  await next.handle(ctx(44,14));
  assert.equal(JSON.parse(prompts.at(-1)!).history.length,0);
  await next.handle(ctx(45,11));
  assert.ok(prompts.at(-1)!.includes("без бюджета") && !prompts.at(-1)!.includes("Новая идея 13"));
  assert.ok(await next.handle(ctx(46,8,admin,"Старый вариант")));
  assert.ok(!briefs.at(-1)!.includes("Обсуждаем привлечение новичков"));
  for(const bad of [
    sample(10),
    "Организуем викторину для новичков в зале. Разошлём приглашение в чат, посчитаем, сколько записалось.",
    "В общем чате обсудим тему вечера. Посчитаем, сколько новичков пришло на встречу.",
    "На встрече разобьёмся на пары. Пригласим подписчиков в чат и посчитаем, сколько новичков пришло.",
    "Снимем рилс о том, как впервые записаться через бота. Сравним просмотры, лайки и сохранения.",
    "Устроим языковой разогрев и предложим поделиться историями в кругу за несколько минут.",
  ]){
    generated=bad;
    ms+=86400000;
    const before=sent.length;
    await next.tick();
    assert.equal(sent.length,before+1);
    assert.ok(!sent.at(-1)!.includes(bad));
    assert.match(sent.at(-1)!,/запис|визит/iu);
    assert.ok(!prompts.at(-1)!.includes("Старый квест"));
  }
  offline=true;
  const before=sent.length;
  for(let i=0;i<17;i++) { ms+=86400000; await next.tick(); }
  const backups=sent.slice(before);
  assert.equal(new Set(backups).size,17);
  for(const text of backups){
    assert.match(text,/Идея дня/);
    assert.match(text,/запис|визит/iu);
    assert.match(text,/посчитаем|сравним/iu);
    assert.doesNotMatch(text,/на встрече |в парах|разогрев|квест|ролями|по кругу|проголосуем/iu);
  }
  assert.equal(JSON.parse(prompts.at(-1)!).previous.length,14);
  assert.ok(sent.every(line=>!/[?՞？]|Нажмите|Ответьте/u.test(line) && line.length<=380));
  ms+=86400000;bot.telegram.sendMessage=async()=>{throw Error("ambiguous")};
  await assert.rejects(next.tick());
  const count=prompts.length; await start().tick();assert.equal(prompts.length,count);
  console.log("OK daily ideas: acquisition, 17 fallbacks, legacy threads, 09 Moscow, destination, restart, threads, sanitization, fallback, no duplicate on timeout");
} finally {await fs.rm(dir,{recursive:true,force:true});}
