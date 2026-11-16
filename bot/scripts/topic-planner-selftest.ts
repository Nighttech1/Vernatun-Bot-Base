import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHmac } from "node:crypto";
import type { Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { callTopicWriter, fillMeetingTopics, replaceMeetingTopic, topicScheduleDates, type TopicContextRow, type TopicPlannerOptions } from "../src/modules/preflightPoster/topicPlanner.js";
import { registerTopicPlanner } from "../src/modules/preflightPoster/registerTopicPlanner.js";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-topic-planner-"));
const secret = "offline-secret-for-signed-topic-writer-".repeat(2);
const url = "https://script.google.com/macros/s/offline-test/exec";
const dates = ["2026-11-10","2026-11-14","2026-11-17","2026-11-24","2026-11-28","2026-12-01","2026-12-08","2026-12-12","2026-12-15","2026-12-22","2026-12-26","2026-12-29"];
assert.deepEqual(topicScheduleDates("2026-12-31", "2026-11-08"), dates);
assert.deepEqual(topicScheduleDates("2026-11-28", "2026-11-20"), ["2026-11-24","2026-11-28"]);
assert.throws(() => topicScheduleDates("2026-02-30", "2026-11-08"));
assert.throws(() => topicScheduleDates("2028-12-31", "2026-11-08"));
type StoredRow = TopicContextRow & { note: string; status: string };
const tuesdayNote = '  Вторник: запись\r\n---\r\n*Условия*  \n';
const saturdayNote = ' Суббота: другой взнос\r\n  Запись отдельно  ';
let stored: StoredRow[] = [
 { rowNumber:3,date:"2026-10-27",time:"20-00",place:"Циферблат, сохранённый адрес",topic:"Богатство и совесть",note:"old note",status:"1" },
 { rowNumber:4,date:"2026-11-17",time:"20:00",place:"Циферблат, сохранённый адрес",topic:"Свобода быть собой",note:tuesdayNote,status:"" },
 { rowNumber:5,date:"2026-11-07",time:"15:00",place:"Старое кафе",topic:"Границы личного пространства",note:saturdayNote,status:"" },
 { rowNumber:6,date:"2026-10-20",time:"20:00",place:"Циферблат, сохранённый адрес",topic:"Кому нужна честность",note:"older Tuesday template at later physical row",status:"" },
];
const calls: Record<string, unknown>[] = [];
const response = (body: object) => new Response(JSON.stringify(body), {status:200,headers:{"Content-Type":"application/json"}});
const toIso = (date: string) => `20${date.slice(6)}-${date.slice(3,5)}-${date.slice(0,2)}`;
const fakeFetch: typeof fetch = async (_target, init) => {
 const envelope = JSON.parse(String(init?.body));
 assert.equal(envelope.signature,createHmac("sha256",secret).update(`${envelope.timestamp}\n${envelope.requestId}\n${envelope.payload}`).digest("hex"));
 assert.equal(String(init?.body).includes(secret),false);
 const payload=JSON.parse(envelope.payload);calls.push(payload);
 if(payload.action==="read_context")return response({ok:true,action:payload.action,rows:stored.map(({status:_status,...row})=>row)});
 if(payload.action==="fill_empty_rows"){
  const written=[],skipped=[];
  for(const row of payload.rows){
   const date=toIso(row.date);
   if(stored.some(item=>item.date===date)){skipped.push(row.date);continue;}
   const rowNumber=stored.length+3;
   stored.push({rowNumber,date,time:row.time,place:row.place,topic:row.topic,note:row.note,status:""});written.push({date:row.date,row:rowNumber});
  }
  return response({ok:true,action:payload.action,written,skipped});
 }
 if(payload.action==="replace_topic"){
  const row=stored.find(item=>item.date===toIso(payload.date));
  if(!row||row.topic!==payload.expectedOldTopic)return response({ok:false,error:"conflict"});
  row.topic=payload.topic;return response({ok:true,action:payload.action});
 }
 throw new Error("Unexpected writer action");
};
const options: TopicPlannerOptions={url,secret,fetchImpl:fakeFetch,queueRoot:root,today:"2026-11-08",pollMs:5,timeoutMs:1000};
const nextJob=async()=>{
 for(let index=0;index<200;index++){
  const names=(await fs.readdir(path.join(root,"queue"))).filter(name=>name.endsWith(".json"));
  if(names.length)return JSON.parse(await fs.readFile(path.join(root,"queue",names[0]),"utf8"));
  await new Promise(resolve=>setTimeout(resolve,5));
 }
 throw new Error("No topic queue job");
};
try {
 for(const dir of ["queue","results"])await fs.mkdir(path.join(root,dir));
 await fs.writeFile(path.join(root,"worker-status.json"),JSON.stringify({version:1,ready:true,updatedAt:Date.now()}));
 const firstBefore=JSON.stringify(stored);
 const fill=fillMeetingTopics("2026-11-17",options);
 const job=await nextJob();
 assert.equal(job.kind,"meeting-topics");assert.deepEqual(job.dates,["2026-11-10","2026-11-14"]);
 assert.ok(job.recentTopics.includes("Богатство и совесть"));
 assert.equal(JSON.stringify(job).includes("запись"),false);
 assert.equal(JSON.stringify(job).includes("взнос"),false);
 const generated=[{date:"2026-11-10",topic:"Цена чужого одобрения"},{date:"2026-11-14",topic:"Право на ошибку"}];
 await fs.writeFile(path.join(root,"results",`${job.id}.json`),JSON.stringify({version:1,id:job.id,ok:true,topics:generated}));
 const report=await fill;assert.equal(report.written,2);assert.equal(report.skipped,1);
 assert.deepEqual(stored.slice(0,4),JSON.parse(firstBefore));
 assert.equal(stored.find(row=>row.date==="2026-11-10")?.place,"Циферблат, сохранённый адрес");
 assert.equal(stored.find(row=>row.date==="2026-11-14")?.place,"");
 assert.equal(stored.find(row=>row.date==="2026-11-14")?.time,"15:00");
 assert.equal(stored.find(row=>row.date==="2026-11-10")?.note,tuesdayNote);
 assert.equal(stored.find(row=>row.date==="2026-11-14")?.note,saturdayNote);
 assert.ok(stored.filter(row=>generated.some(item=>item.date===row.date)).every(row=>row.status===""));
 await fs.unlink(path.join(root,"queue",`${job.id}.json`));
 const beforeNoop=JSON.stringify(stored),callsBefore=calls.length;
 const noOp=await fillMeetingTopics("2026-11-17",options);
 assert.equal(noOp.written,0);assert.equal(noOp.rows.length,0);assert.equal(calls.length,callsBefore+1);
 assert.equal((await fs.readdir(path.join(root,"queue"))).length,0);assert.equal(JSON.stringify(stored),beforeNoop);

 await replaceMeetingTopic("2026-11-10","Границы личной свободы",options);
 const changed=stored.find(row=>row.date==="2026-11-10")!;assert.equal(changed.topic,"Границы личной свободы");assert.equal(changed.place,"Циферблат, сохранённый адрес");
 const cas=calls.findLast(item=>item.action==="replace_topic")!;assert.equal(cas.expectedOldTopic,"Цена чужого одобрения");
 const writerCallsBeforeBad=calls.filter(item=>item.action==="fill_empty_rows").length;
 const failed=fillMeetingTopics("2026-11-24",options);
 const badJob=await nextJob();
 await fs.writeFile(path.join(root,"results",`${badJob.id}.json`),JSON.stringify({version:1,id:badJob.id,ok:true,topics:[{date:badJob.dates[0],topic:"Границы личной свободы"}]}));
 await assert.rejects(failed,/Генератор/);
 assert.equal(calls.filter(item=>item.action==="fill_empty_rows").length,writerCallsBeforeBad);
 await fs.unlink(path.join(root,"queue",`${badJob.id}.json`));
 const savedRows=stored;
 stored=stored.filter(row=>new Date(`${row.date}T00:00:00Z`).getUTCDay()!==6);
 const writesBeforeMissing=calls.filter(item=>item.action==="fill_empty_rows").length;
 await assert.rejects(fillMeetingTopics("2026-11-28",options),/примечание.*субботних/);
 assert.equal((await fs.readdir(path.join(root,"queue"))).length,0,"Missing weekday note must fail before model queueing");
 assert.equal(calls.filter(item=>item.action==="fill_empty_rows").length,writesBeforeMissing);
 stored=savedRows;
 await assert.rejects(callTopicWriter({action:"read_context"},{...options,url:"https://example.test/exec"}),/не настроена/);

 // A long Google request must not retain the Telegram update handler.
 const handlers=new Map<string,(ctx:unknown)=>Promise<void>>();
 const messages:string[]=[];let release!:()=>void,fetchCount=0;
 const wait=new Promise<void>(resolve=>{release=resolve});
 const slowFetch:typeof fetch=async(target,init)=>{fetchCount++;await wait;return fakeFetch(target,init)};
 const bot={command:(name:string,handler:(ctx:unknown)=>Promise<void>)=>handlers.set(name,handler),telegram:{sendMessage:async(_id:number,text:string)=>{messages.push(text);return {message_id:1}}}} as unknown as Telegraf;
 const prisma={contentConfig:{findUnique:async()=>null}} as unknown as PrismaClient;
 const env={botCreatorTelegramUserId:100,cartelTelegramUserIdsFromEnv:[]} as unknown as EnvShape;
 registerTopicPlanner(bot,prisma,env,{...options,fetchImpl:slowFetch});
 const context={chat:{type:"private"},from:{id:100},message:{text:"/topics_fill 2026-11-17"},reply:async(text:string)=>{messages.push(text)}};
 await Promise.race([handlers.get("topics_fill")!(context),new Promise((_,reject)=>setTimeout(()=>reject(new Error("Telegram handler blocked")),1000))]);
 await handlers.get("topics_fill")!(context);
 assert.ok(messages.some(text=>text.includes("ещё выполняется")));assert.equal(fetchCount,1);
 await handlers.get("topics_fill")!({...context,from:{id:999}});assert.equal(fetchCount,1);
 release();
 for(let index=0;index<100&&!messages.some(text=>text.includes("Все даты"));index++)await new Promise(resolve=>setTimeout(resolve,5));
 assert.ok(messages.some(text=>text.includes("Все даты")));
 console.log("OK topic-planner-selftest: exact12-date schedule, HMAC without secret in body, occupied-date/noop skip before AI, actual fakequeue->write/readback, Tuesday venue/Saturday blank, old note/status preserved, CAS topic edit, repeated-topic rejection without write, admin-only nonblocking commands and in-flight guard");
}finally{await fs.rm(root,{recursive:true,force:true});}
