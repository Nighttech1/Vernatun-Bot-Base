import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Telegraf } from "telegraf";
import type { EnvShape } from "../src/env.js";
import { createSubscriptionVocabFlow } from "../src/modules/vocabRenderer/registerVocabRenderer.js";
import { generateSubscriptionVocab, validSubscriptionWords } from "../src/modules/vocabRenderer/subscriptionVocab.js";
import sharp from "sharp";
import { publishSubscriptionVocabApproved } from "../src/modules/vocabRenderer/publishVocab.js";

const words = [ ["տուն","дом"], ["սենյակ","комната"], ["դուռ","дверь"], ["պատուհան","окно"], ["Իմ տունը","Мой дом"], ["Բարի գալուստ","Добро пожаловать"], ["Ես տանն եմ","Я дома"], ["Արի ներս","Заходи"] ].map(([armenian_word,russian_translation],i) => ({armenian_word:armenian_word!,russian_translation:russian_translation!,transcription:["тун","сеняк","дур","патухан","им тунэ","бари галуст","ес танн эм","ари нерс"][i]!}));
assert.ok(validSubscriptionWords(words));
const intro = "Ловите слова для нашей встречи — заходите в разговор как к себе домой!";
const photos: any[] = [], messages: any[] = [];
const bot={telegram:{sendPhoto:async (...args:any[])=>{photos.push(args);return {};},sendMessage:async (...args:any[])=>{messages.push(args);return {};}}} as unknown as Telegraf;
const env={testChatId:"-1001",mainChatId:"-1002",telegramChannelId:"-1003"} as EnvShape;
const source={announceText:"Тема: Дом",publishedAt:new Date().toISOString()};
let published=0, generated=0, renderFail=false;
let hold: Promise<void>|undefined, release: (()=>void)|undefined;
const deps={
  load:async()=>source,
  generate:async (text:string,_date:string,options:any)=>{generated++;assert.equal(text,source.announceText);assert.equal(options.topicTitle,"Дом");if(hold) await hold;return {ok:true as const,jobId:randomUUID(),words,postIntro:intro,topicTitle:"Дом",photo:Buffer.from("background")};},
  render:async(_words:any,_photo:any,topicTitle:string)=>{assert.equal(topicTitle,"Дом");return renderFail?{ok:false as const,error:"overflow"}:{ok:true as const,png:Buffer.from("finished-card"),html:""};},
  publish:async(_telegram:unknown,_env:unknown,payload:{postIntro:string})=>{assert.equal(payload.postIntro,intro);published++;return {ok:true as const,sent:1};},
};
const flow=createSubscriptionVocabFlow(bot,env,deps);
const previewId=()=>photos.at(-1)[2].reply_markup.inline_keyboard[0][0].callback_data.split(":")[1] as string;
await flow.start(1); assert.ok(!messages.some(message => message[1] === intro)); assert.equal(photos[0][2].caption, intro); assert.equal(photos[0][2].show_caption_above_media, true); assert.equal(photos.length,1); assert.equal(published,0);
const first=previewId(); await flow.start(1); const second=previewId(); assert.notEqual(first,second);
assert.equal(await flow.approve(1,first),false); assert.equal(published,0);
const approved=await Promise.all([flow.approve(1,second),flow.approve(1,second)]);
assert.deepEqual(approved,[true,false]); assert.equal(published,1);
await flow.start(1); const third=previewId(); renderFail=true; await flow.start(1);
assert.equal(await flow.approve(1,third),false,'failed generation invalidates old preview'); renderFail=false;
hold=new Promise<void>(resolve=>{release=resolve;}); const start=flow.start(1);
await new Promise(resolve=>setTimeout(resolve,5)); const before=generated; await flow.start(1); assert.equal(generated,before,'repeat tap must not enqueue a second job');
const cancelId=messages.at(-2)?.[2]?.reply_markup?.inline_keyboard?.[0]?.[0]?.callback_data?.split(":")[1] ?? messages.findLast(m=>m[2]?.reply_markup)?.[2].reply_markup.inline_keyboard[0][0].callback_data.split(":")[1];
assert.ok(flow.cancel(1,cancelId)); const photoCount=photos.length; release!(); await start; assert.equal(photos.length,photoCount); hold=undefined;
await flow.start(1); const fourth=previewId(); assert.equal(flow.cancel(1,fourth),true); assert.equal(await flow.approve(1,fourth),false);
const noSource=createSubscriptionVocabFlow(bot,env,{...deps,load:async()=>null}); const count=generated; await noSource.start(1); assert.equal(generated,count);

let hash="reviewed-article";
const gated=createSubscriptionVocabFlow(bot,env,{...deps,load:async()=>({...source,hash})});
await gated.start(1);
const previous=previewId();hash="different-article";
assert.equal(await gated.approve(1,previous),false);
assert.equal(published,1);

// Exercise real publication routing with an in-memory Telegram transport.
const deliveries: unknown[][] = [];
const transport = {
  sendMessage: async (id: unknown, text: string) => { deliveries.push([id,"text",text]); },
  sendPhoto: async (id: unknown, _photo: unknown, options: any) => { deliveries.push([id, "photo", options.caption, options.show_caption_above_media]); },
};
const delivery = await publishSubscriptionVocabApproved(transport as any, env, { imagePng: Buffer.from("card"), postIntro: intro });
assert.ok(delivery.ok);
assert.ok(delivery.sent > 0);
assert.equal(deliveries.length, delivery.sent);
assert.equal(new Set(deliveries.map(([id]) => id)).size, delivery.sent);
for (const [, ...post] of deliveries) assert.deepEqual(post, ["photo", intro, true]);

const dir=await fs.mkdtemp(path.join(os.tmpdir(),"vocab-caller-test-"));
try {
  await fs.mkdir(path.join(dir,"queue")); await fs.mkdir(path.join(dir,"results"));
  await fs.writeFile(path.join(dir,"worker-status.json"),JSON.stringify({version:1,ready:true,updatedAt:Date.now()}));
  const pending=generateSubscriptionVocab(source.announceText,source.publishedAt,{queueRoot:dir,pollMs:2,timeoutMs:2000});
  let file:string|undefined;
  for(let i=0;i<100&&!file;i++){file=(await fs.readdir(path.join(dir,"queue"))).find(f=>f.endsWith(".json"));if(!file)await new Promise(r=>setTimeout(r,2));}
  assert.ok(file);const job=JSON.parse(await fs.readFile(path.join(dir,"queue",file!),"utf8"));
  assert.equal(job.kind,"vocab-generation"); assert.equal(job.announceText,source.announceText); assert.equal(job.topicTitle,"Дом"); assert.equal("apiKey" in job,false);
  const photo=await sharp({create:{width:600,height:800,channels:3,background:{r:30,g:60,b:90}}}).png().toBuffer();
  await fs.writeFile(path.join(dir,"results",`${job.id}.photo.png`),photo);
  await fs.writeFile(path.join(dir,"results",file!),JSON.stringify({version:1,id:job.id,kind:"vocab-generation",ok:true,builtInImageGeneration:true,photoFile:`${job.id}.photo.png`,words,postIntro:intro,topicTitle:"Дом"}));
  const result=await pending;assert.ok(result.ok);assert.equal(result.postIntro,intro);
  const controller=new AbortController(); const cancelPending=generateSubscriptionVocab(source.announceText,source.publishedAt,{queueRoot:dir,pollMs:2,timeoutMs:2000,signal:controller.signal});
  let other:string|undefined;
  for(let i=0;i<100&&!other;i++){other=(await fs.readdir(path.join(dir,"queue"))).find(f=>f.endsWith(".json")&&f!==file);if(!other)await new Promise(r=>setTimeout(r,2));}
  controller.abort();const cancelResult=await cancelPending;assert.equal(cancelResult.ok,false);assert.ok((await fs.readdir(path.join(dir,"queue"))).some(f=>f.endsWith(".cancel")));
}finally{await fs.rm(dir,{recursive:true,force:true});}
console.log("PASS vocabulary flow: single private preview, published source, stale/duplicate approval, invalidation, repeat tap, cancellation, no-source, IPC roundtrip and cancellation marker");
