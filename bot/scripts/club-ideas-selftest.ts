import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { clubIdeas } from "../src/organizer/creatorConversation.js";
import { QUESTIONS_ADMIN_CHAT_ID as admin } from "../src/modules/preflightPoster/meetingDiscussion.js";
const dir = await fs.mkdtemp(path.join(os.tmpdir(),"vernatun-ideas-"));
try {
  const sent:string[] = [], prompts:string[] = [];
  let ms = Date.parse("2026-12-20T05:59Z"), id = 10, offline = false;
  const bot:any = {telegram:{sendMessage:async (chat:number,text:string) => {
    assert.equal(chat,admin); sent.push(text); return {message_id:++id};
  }}};
  const start = () => clubIdeas(bot,{} as any,async (_,opts) => {
    const data = JSON.parse(opts.messages.at(-1)!.content);
    prompts.push(opts.messages.at(-1)!.content);
    const system = opts.messages[0]!.content;
    if (data.question) {
      assert.ok(system.includes("Не поддакивай") && system.includes("наблюдаемым критерием"));
      assert.ok(system.includes("к собственным идеям"));
    } else assert.ok(!system.includes("Не поддакивай"),"Daily broadcast stays a suggestion, not a critique");
    if(offline) throw Error("hidden_token");
    return {ok:true,provider:"openai",content:data.question ? "Реплика " + id + ". Что скажете?" :
      "Новая идея "+id+". На встрече соберём несколько коротких историй, обсудим их в парах и сравним результаты в общем кругу. Попробуем?"};
  },dir,()=>ms);
  const first = start();
  await first.tick(); assert.equal(sent.length,0);
  ms+=60000;
  await Promise.all([first.tick(),first.tick()]);
  const next = start();
  await next.tick(); assert.equal(sent.length,1);
  function ctx(mid:number,parent:number,chat=admin,question="Как играть вдвоём?") {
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
  await start().handle(ctx(43,12,admin,"А без реквизита? пароль: abc123"));
  assert.ok(prompts.at(-1)!.includes("вдвоём") && prompts.at(-1)!.includes("Новая идея 10"));
  assert.ok(!prompts.at(-1)!.includes("abc123"));
  ms+=86400000;
  await next.tick();
  assert.ok(!prompts.at(-1)!.includes("вдвоём"));
  await next.handle(ctx(44,14));
  assert.equal(JSON.parse(prompts.at(-1)!).history.length,0);
  await next.handle(ctx(45,11));
  assert.ok(prompts.at(-1)!.includes("без реквизита") && !prompts.at(-1)!.includes("Новая идея 13"));
  offline=true; ms+=86400000;
  await next.tick(); assert.match(sent.at(-1)!,/Идея дня/);
  for(let i=0;i<14;i++) { ms+=86400000; await next.tick(); }
  assert.ok(sent.every(line=>!/[?՞？]|Нажмите|Ответьте/u.test(line) && line.length<=380));
  ms+=86400000;bot.telegram.sendMessage=async()=>{throw Error("ambiguous")};
  await assert.rejects(next.tick());
  const count=prompts.length; await start().tick();assert.equal(prompts.length,count);
  console.log("OK daily ideas: 09 Moscow, destination, restart, threads, sanitization, fallback, no duplicate on timeout");
} finally {await fs.rm(dir,{recursive:true,force:true});}
