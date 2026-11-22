/** Independent failure-stage regression using temp files and mocked transport only. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import type { Context, Telegraf } from "telegraf";
import type { EnvShape } from "../src/env.js";
import * as discussionModule from "../src/modules/preflightPoster/meetingDiscussion.js";
import { registerMeetingQuestions, type ManualMeetingQuestionsOptions } from "../src/modules/preflightPoster/registerMeetingQuestions.js";

globalThis.fetch = (() => { throw new Error("Network forbidden in regression fixture"); }) as typeof fetch;
const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-question-stages-"));
const owner = 42;
const uuid = "94444444-4444-4444-8444-444444444444";
const topic = "Комфорт против развития";
type Handler = (ctx: Context) => Promise<void>;
const sheet = async () => ({ok:true as const,event:{topic,date:"10.11.26",time:"20:00",place:"Fixture"},brief:"unused"});

function packet(long=false): discussionModule.MeetingDiscussion {
  const questions=Array.from({length:20},(_,i)=>({
    ru:long?`Как ${"важный ".repeat(16)}выбор ${i+1} меняет жизнь?`:`Как выбор номер ${i+1} влияет на ваше развитие?`,
    hy:long?`Ինչպե՞ս է ${"որոշում ".repeat(22)}${i+1} ազդում կյանքի վրա։`:`Ինչպե՞ս է ${i+1} որոշումն ազդում ձեր զարգացման վրա։`,
  }));
  return{format:discussionModule.DISCUSSION_FORMAT,topic,questions,answerReview:{version:1,status:"passed",reviewerThreadId:uuid,checkedPairs:190,repairRounds:0,questionSha256:createHash("sha256").update(JSON.stringify(questions)).digest("hex")}};
}
async function handlerCase(name: string, options: ManualMeetingQuestionsOptions, throwQuestionPart = 0) {
  const stateDir = path.join(root,name);
  const handlers = new Map<string,Handler>();
  const sent: {uid:number;text:string}[] = [];
  let questionParts=0;
  const bot = {action:()=>{},command:(key:string,fn:Handler)=>handlers.set(key,fn),telegram:{sendMessage:async(uid:number,text:string)=>{
    if(text.startsWith("🗣 20 вопросов")||/^\d+\. /u.test(text)){
      questionParts++;if(questionParts===throwQuestionPart)throw new Error("private transport failure must stay private");
    }
    sent.push({uid,text});return{message_id:sent.length};
  }}} as unknown as Telegraf;
  const control=registerMeetingQuestions(bot,{botCreatorTelegramUserId:owner} as EnvShape,{stateDir,...options});
  const ctx={from:{id:owner,is_bot:false},chat:{id:owner,type:"private"},update:{update_id:100}} as unknown as Context;
  await handlers.get("meeting_questions")!(ctx);await control.waitForIdle();
  const files=(await fs.readdir(stateDir)).filter(name=>name.endsWith(".json"));assert.equal(files.length,1);
  const receipt=JSON.parse(await fs.readFile(path.join(stateDir,files[0]),"utf8"));
  assert.ok(sent.every(message=>message.uid===owner));
  return{sent,receipt};
}

async function queueCase(name:string,failure:Record<string,unknown>, privateHostDraft=false) {
  const queueRoot=path.join(root,name);await fs.mkdir(path.join(queueRoot,"queue"),{recursive:true});await fs.mkdir(path.join(queueRoot,"results"));
  await fs.writeFile(path.join(queueRoot,"worker-status.json"),JSON.stringify({version:1,ready:true,updatedAt:Date.now()}));
  let observedJobId:string|undefined;let writing=false;
  const interval=setInterval(()=>{
    if(writing||observedJobId)return;writing=true;
    void (async()=>{for(const name of await fs.readdir(path.join(queueRoot,"queue"))){
      if(!name.endsWith(".json"))continue;
      const job=JSON.parse(await fs.readFile(path.join(queueRoot,"queue",name),"utf8"));observedJobId=job.id;
      const temporary=path.join(queueRoot,"results",`.${name}.tmp`);
      await fs.writeFile(temporary,JSON.stringify({version:1,id:job.id,ok:false,...failure}));
      await fs.rename(temporary,path.join(queueRoot,"results",name));
    }})().finally(()=>{writing=false;});
  },5);
  try{
    const result=await discussionModule.generateMeetingDiscussion(topic,`Тема: ${topic}`,{queueRoot,timeoutMs:1500,pollMs:10,privateHostDraft});
    assert.equal(result.ok,false);
    return{result:result as {ok:false;error:string;jobId?:string;stage?:string;errorCode?:string;draft?:{topic:string}},observedJobId};
  }finally{clearInterval(interval);while(writing)await new Promise(resolve=>setTimeout(resolve,5));}
}

try{
  const exports=discussionModule as unknown as {DISCUSSION_WAIT_MS:number;DISCUSSION_WORKER_BUDGET_MS:number};
  assert.equal(exports.DISCUSSION_WORKER_BUDGET_MS,900000);
  assert.equal(exports.DISCUSSION_WAIT_MS,960000);
  assert.ok(exports.DISCUSSION_WAIT_MS>exports.DISCUSSION_WORKER_BUDGET_MS);
  const reviewFailure=await queueCase("review-result",{error:"discussion_timeout",stage:"review"});
  assert.equal(reviewFailure.result.jobId,reviewFailure.observedJobId);
  assert.equal(reviewFailure.result.stage,"review");
  assert.equal(reviewFailure.result.errorCode,"discussion_timeout");
  const legacy=await queueCase("legacy-result",{error:"discussion_unavailable"});
  assert.equal(legacy.result.jobId,legacy.observedJobId);
  assert.ok(legacy.result.stage===undefined||legacy.result.stage==="unknown");
  const hostile=await queueCase("untrusted-result",{error:"private_token=DO_NOT_LEAK",stage:"/private/path/DO_NOT_LEAK"});
  assert.ok(!JSON.stringify(hostile.result).includes("DO_NOT_LEAK"),"Only allowlisted failure metadata may leave the adapter");
  const failedReview=await handlerCase("review-handler",{fetchMeeting:sheet,generate:async()=>({ok:false as const,error:"DO_NOT_LEAK",jobId:uuid,stage:"review",errorCode:"discussion_timeout"})});
  assert.equal(failedReview.receipt.jobId,uuid);
  assert.equal(failedReview.receipt.stage,"review");
  assert.equal(failedReview.receipt.errorCode,"discussion_timeout");
  assert.equal(failedReview.receipt.deliveredParts,0);
  assert.equal(failedReview.receipt.status,"failed_no_retry");
  const finalStatus=failedReview.sent.at(-1)!.text;
  assert.ok(!/Проверьте тему в таблице|Не удалось прочитать активную тему/u.test(finalStatus),"Review failure must not contradict successful Sheet read");
  assert.ok(/провер|вопрос/iu.test(finalStatus));
  assert.ok(!finalStatus.includes(uuid)&&!finalStatus.includes("DO_NOT_LEAK"));
  const {answerReview: _review, ...draft} = packet();
  const failure = {error:"discussion_timeout",stage:"review",privateHostDraft:draft};
  assert.equal((await queueCase("opted-in", failure, true)).result.draft?.topic, topic);
  assert.equal((await queueCase("ordinary", failure)).result.draft, undefined);
  assert.equal((await queueCase("wrong-topic", {...failure,privateHostDraft:{...draft,topic:"Другая тема"}}, true)).result.draft, undefined);
  const draftRun = await handlerCase("private-draft", {fetchMeeting:sheet, generate:async (_topic, _caption, options) => {
    assert.equal(options?.privateHostDraft, true);
    return {ok:false as const, error:"review timeout", stage:"review", draft};
  }});
  assert.equal(draftRun.receipt.status, "sent");
  assert.equal(draftRun.receipt.reviewPassed, false);
  assert.match(draftRun.sent.map(x=>x.text).join("\n"), /Черновик[\s\S]*20\. /u);
  const failedSheet=await handlerCase("sheet-handler",{fetchMeeting:async()=>({ok:false as const,reason:"network_error"}),generate:async()=>{throw new Error("Model must not run before Sheet success");}});
  assert.equal(failedSheet.receipt.deliveredParts,0);
  assert.ok(/таблиц|тем/iu.test(failedSheet.sent.at(-1)!.text));
  assert.ok(!failedSheet.sent.some(message=>message.text.startsWith("🗣 20 вопросов")));
  const firstDelivery=await handlerCase("delivery-handler",{fetchMeeting:sheet,generate:async()=>({ok:true as const,discussion:packet(),jobId:uuid})},1);
  assert.equal(firstDelivery.receipt.deliveredParts,0);
  assert.ok(/достав|отправ/iu.test(firstDelivery.sent.at(-1)!.text),"Delivery failure after a valid packet must be described as delivery");
  assert.ok(!/таблиц/iu.test(firstDelivery.sent.at(-1)!.text));
  const partial=await handlerCase("partial-handler",{fetchMeeting:sheet,generate:async()=>({ok:true as const,discussion:packet(true),jobId:uuid})},2);
  assert.equal(partial.receipt.deliveredParts,1);
  assert.equal(partial.receipt.status,"failed_no_retry");
  assert.ok(/Не все вопросы|не все вопросы/u.test(partial.sent.at(-1)!.text));
  console.log("OK manual-questions-stage-regression: bounded caller budget, review jobId/stage/category retained, legacy and hostile metadata safe, correct private Sheet/review statuses; temp files and mocked transport only");
}finally{await fs.rm(root,{recursive:true,force:true});}
