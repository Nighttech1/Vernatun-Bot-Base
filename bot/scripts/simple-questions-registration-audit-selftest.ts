/** Independent real registration/approval handlers, isolated files and denied network. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import https from "node:https";
import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../src/env.js";
import { registerBroadcasterModule, CB_INVITE_SEND_ALL, CB_INVITE_CANCEL } from "../src/modules/broadcaster/registerBroadcaster.js";
import { CB_INVITE_SEND_FREE, CB_JOIN_FAMILY } from "../src/help/familyMenu.js";
import { saveLastMeetingAnnounceFromPublish } from "../src/modules/broadcaster/lastMeetingAnnounce.js";
import { setInviteAudienceMode } from "../src/modules/broadcaster/inviteAudienceMode.js";
import { listCheckinUsers } from "../src/modules/broadcaster/usersCsv.js";

const noNetwork=()=>{throw new Error("Network forbidden in independent audit");};
globalThis.fetch=noNetwork as typeof fetch;
http.request=noNetwork as typeof http.request;https.request=noNetwork as typeof https.request;
const directory=await fs.mkdtemp(path.join(os.tmpdir(),"vernatun-handler-registration-"));
const files:Record<string,string>={BROADCASTER_USERS_CSV:"users.csv",BROADCASTER_STATS_CSV:"stats.csv",BROADCASTER_STATS_JOURNAL:"stats.jsonl",BROADCASTER_LATEST_BROADCAST:"latest.json",BROADCASTER_BROADCAST_HISTORY:"history.json",BROADCASTER_POLL_INDEX:"polls.json",BROADCASTER_LAST_ANNOUNCE_META:"announce.json",BROADCASTER_LAST_ANNOUNCE_IMAGE:"announce.png",BROADCASTER_INVITE_AUDIENCE:"audience.json"};
const previous=Object.fromEntries(Object.keys(files).map(key=>[key,process.env[key]]));
for(const[key,file]of Object.entries(files))process.env[key]=path.join(directory,file);
const owner=910000;const commands=new Map<string,(ctx:Context)=>Promise<void>>();const actions=new Map<string,(ctx:Context)=>Promise<void>>();
const photos:{id:number;caption:string}[]=[];const replies:{id:number;text:string}[]=[];const previews:number[]=[];const blocked=new Set<number>();
const profiles=new Map<number,Record<string,unknown>>([[910001,{tgId:910001n,xp:77,role:"admin",history:["keep-old"]}]]);
let message=0;
const bot={command:(name:string,fn:(ctx:Context)=>Promise<void>)=>commands.set(name,fn),action:(name:string,fn:(ctx:Context)=>Promise<void>)=>actions.set(name,fn),on:()=>{},telegram:{
  sendPhoto:async(id:number,_photo:unknown,extra:{caption:string})=>{photos.push({id,caption:extra.caption});if(blocked.has(id))throw Object.assign(new Error("blocked fixture"),{response:{error_code:403}});return{message_id:++message};},
  sendMessage:async(id:number,text:string)=>{replies.push({id,text});return{message_id:++message};},
  sendPoll:async()=>({message_id:++message,poll:{id:`poll-${message}`}}),
}} as unknown as Telegraf;
const prisma={contentConfig:{findUnique:async()=>null},user:{upsert:async(args:{where:{tgId:bigint};create:Record<string,unknown>;update:Record<string,unknown>})=>{
  assert.deepEqual(Object.keys(args.update).sort(),["displayName","username"],"Registration cannot reset points/role/history");
  const id=Number(args.where.tgId);profiles.set(id,{...(profiles.get(id)??args.create),...args.update});return profiles.get(id);
}}} as unknown as PrismaClient;
const env={botCreatorTelegramUserId:owner,broadcasterAdminIds:[],cartelTelegramUserIdsFromEnv:[]} as unknown as EnvShape;
function context(id=owner,preview=previews.at(-1)??0,kind="private"):Context{return{from:{id,is_bot:false,first_name:"Fixture",username:`fixture_${id}`},chat:{id:kind==="private"?id:-910,type:kind},telegram:bot.telegram,
  callbackQuery:{id:`callback-${++message}`,message:{message_id:preview,chat:{id,type:kind}}},answerCbQuery:async()=>true,editMessageReplyMarkup:async()=>true,
  reply:async(text:string)=>{replies.push({id,text});return{message_id:++message};},replyWithPhoto:async()=>{const id=++message;previews.push(id);return{message_id:id};},
}as unknown as Context;}
async function preview(text:string){await saveLastMeetingAnnounceFromPublish({text,photoFileId:"fixture-photo"});const before=previews.length;await actions.get(CB_INVITE_SEND_FREE)!(context());return previews.length>before?previews.at(-1)!:0;}
async function settled(before:number){for(let i=0;i<1200;i++){if(replies.slice(before).some(reply=>reply.text.includes("Рассылка завершена")))return;await new Promise(resolve=>setTimeout(resolve,10));}throw new Error("Mock campaign did not settle");}
try{
  registerBroadcasterModule(bot,prisma,env);
  await setInviteAudienceMode("all");
  if(!process.argv.includes("--probe-stale")){
  await commands.get("start")!(context(910001));
  const initial=(await listCheckinUsers()).find(user=>user.userId===910001)!;
  await actions.get(CB_JOIN_FAMILY)!(context(910001));
  await commands.get("start")!(context(910001));
  assert.equal((await listCheckinUsers()).filter(user=>user.userId===910001).length,1);
  assert.equal((await listCheckinUsers()).find(user=>user.userId===910001)!.joinedDate,initial.joinedDate);
  assert.equal(profiles.get(910001)!.xp,77);assert.equal(profiles.get(910001)!.role,"admin");assert.deepEqual(profiles.get(910001)!.history,["keep-old"]);
  assert.equal(replies.filter(reply=>reply.id===910001&&reply.text==="Вы записаны в базу семьи.").length,1,"Repeated start/join has only one new-registration acknowledgement");
  await Promise.all(Array.from({length:20},(_,i)=>commands.get("start")!(context(910010+i))));
  await Promise.all(Array.from({length:12},()=>actions.get(CB_JOIN_FAMILY)!(context(910099))));
  const registered=await listCheckinUsers();assert.equal(registered.length,22);assert.equal(new Set(registered.map(user=>user.userId)).size,22);
  assert.equal(replies.filter(reply=>reply.id===910099&&reply.text==="Вы записаны в базу семьи.").length,1);
  const count=registered.length;await commands.get("start")!(context(910200,0,"supergroup"));await actions.get(CB_JOIN_FAMILY)!(context(910200,0,"supergroup"));
  assert.equal((await listCheckinUsers()).length,count,"Group messages never create private consent");
  assert.equal(photos.length,0,"No campaign means registration sends no catch-up invite");
  }

  const stale=await preview("Тема: Старая встреча\n10.11.2001, 20:00\nFixture");
  if(stale){const before=replies.length;await actions.get(CB_INVITE_SEND_ALL)!(context(owner,stale));await settled(before);}
  assert.equal(stale,0,"A past archived meeting must be rejected before invitation preview");
  assert.equal(photos.length,0,"A past archived meeting must never start a private campaign");

  if(!process.argv.includes("--probe-stale")){
  for(const text of ["Тема: Без даты", "Тема: Без года\n17 ноября, 20:00", "Тема: Неверный день\n31.02.2099, 20:00", "Тема: Две даты\n17.11.2099 и 24.11.2099, 20:00"]){
    assert.equal(await preview(text),0,"Missing, yearless, impossible and competing dates cannot create an approvable preview");
  }
  const today=new Intl.DateTimeFormat("en-GB",{timeZone:"Europe/Moscow",day:"2-digit",month:"2-digit",year:"numeric"}).format(new Date()).replaceAll("/",".");
  const todayPreview=await preview(`Тема: Сегодня\n${today}, 20:00`);assert.ok(todayPreview,"An explicit valid Moscow-today date can be previewed");
  await actions.get(CB_INVITE_CANCEL)!(context(owner,todayPreview));
  const repeatedDate=await preview("Тема: Повтор даты\n17.11.2099, 20:00\nДата: 17.11.2099");assert.ok(repeatedDate);await actions.get(CB_INVITE_CANCEL)!(context(owner,repeatedDate));
  const midnightPreview=await preview("Тема: Вчерашнее превью\n17.11.2099, 20:00");assert.ok(midnightPreview);
  const NativeDate=Date;const futureClock=NativeDate.parse("2100-01-01T00:00:00Z");
  globalThis.Date=class extends NativeDate{
    constructor(value?:string|number|Date){super(value===undefined?futureClock:typeof value==="number"?value:typeof value==="string"?NativeDate.parse(value):value.getTime());}
    static now(){return futureClock;}
  }as DateConstructor;
  try{await actions.get(CB_INVITE_SEND_ALL)!(context(owner,midnightPreview));assert.equal(photos.length,0,"Approval must recheck a preview that expired across midnight");}
  finally{globalThis.Date=NativeDate;}
  const fresh=await preview("Тема: Свежая встреча\n17.11.2099, 20:00\nFixture");assert.ok(fresh);
  const snapshot=new Set((await listCheckinUsers()).map(user=>user.userId));snapshot.add(owner);
  await commands.get("start")!(context(910300));
  await actions.get(CB_INVITE_SEND_ALL)!(context(910400,fresh));await actions.get(CB_INVITE_SEND_ALL)!(context(owner,fresh,"supergroup"));assert.equal(photos.length,0);
  blocked.add(910010);const before=replies.length;
  await Promise.all([actions.get(CB_INVITE_SEND_ALL)!(context(owner,fresh)),actions.get(CB_INVITE_SEND_ALL)!(context(owner,fresh))]);await settled(before);
  assert.deepEqual(new Set(photos.map(photo=>photo.id)),snapshot,"Approval sends once to the frozen confirmed family list plus approving owner");
  assert.equal(photos.length,snapshot.size);assert.ok(!photos.some(photo=>photo.id===910300));
  assert.ok(replies.some(reply=>reply.text.includes("Не доставлено: 1")));
  const sent=photos.length;const canceled=await preview("Тема: Отмена\n24.11.2099, 20:00");await actions.get(CB_INVITE_CANCEL)!(context(owner,canceled));await actions.get(CB_INVITE_SEND_ALL)!(context(owner,canceled));assert.equal(photos.length,sent);
  await setInviteAudienceMode("creator_only");const single=await preview("Тема: Только создателю\n01.12.2099, 20:00");const cursor=replies.length;await actions.get(CB_INVITE_SEND_ALL)!(context(owner,single));await settled(cursor);assert.deepEqual(photos.slice(sent).map(photo=>photo.id),[owner]);
  console.log("OK simple-questions-registration-audit: actual start/join repeated/concurrent registrations preserve roles/points, no group consent/catchup, stale archive blocked, fresh all/creator/frozen recipients/cancel/double approval/blocked transport; denied network, mocked DB/Telegram only");
  }else console.log("OK independent stale-archive probe: expired archive does not create preview or send a private campaign; mocked transport only");
}finally{
  await actions.get(CB_INVITE_CANCEL)?.(context());
  for(const[key,value]of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  assert.ok(path.resolve(directory).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(directory,{recursive:true,force:true});
}
