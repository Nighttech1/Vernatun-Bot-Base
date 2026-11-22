/** Independent slow-review boundary regression. Injected model only; no network or production data. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { generateReviewedDiscussion } from './announce-subscription-worker.mjs';

const topic = 'Комфорт против развития';
const format = 'ru-hy-v2-answer-reviewed';
// Mechanical protocol data deliberately does not claim real answer-space diversity.
const candidate = { status: 'discussed', format, topic,
  questions: Array.from({length:20}, (_, i) => ({
    ru: `Как решение номер ${i + 1} влияет на ваше развитие?`,
    hy: `Ինչպե՞ս է ${i + 1} որոշումն ազդում ձեր զարգացման վրա։`,
  })), checks: {open_ended:true,medium_difficulty:true,varied_positions:true,topic_specific:true,no_politics_religion_history:true,faithful_armenian_translation:true} };
const hash = questions => createHash('sha256').update(JSON.stringify(questions)).digest('hex');
const audit = (questions, conflicts=[]) => ({status:'reviewed',questionSha256:hash(questions),comparedPairs:190,
  items:questions.map((_,i)=>({index:i+1,angle:`Отдельный предмет проверки ${i+1}`,likelyAnswer:`Вероятный конкретный ответ ${i+1}`})),
  conflicts,qualityIssues:[],checks:{all_pairs_compared:true,simple_open_topic_questions:true,faithful_armenian_translation:true,no_politics_religion_history:true},verdict:conflicts.length?'repair':'pass'});
const review = audit(candidate.questions);
const events = (value, index) => JSON.stringify({type:'thread.started',thread_id:`90000000-0000-4000-8000-${String(index + 1).padStart(12,'0')}`})+'\n'+JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}});
const job = {version:1,id:'91111111-1111-4111-8111-111111111111',kind:'meeting-discussion',format,topic,caption:`Тема: ${topic}`,createdAt:Date.now()};
const root = await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-slow-review-'));
const originalNow = Date.now;
let now = 1000000;
Date.now = () => now;
const caps=[];
let number=0;
async function runCase(responses, durations, {cancelAt=-1, advanceBeyondTotalAt=-1}={}) {
  const directory=path.join(root,String(++number));await fs.mkdir(directory);
  const controller=new AbortController();const calls=[];now=1000000;
  const promise=generateReviewedDiscussion(job,{bin:'never-executed-test-runner',env:{}},directory,controller.signal,async(_bin,_args,options)=>{
    const index=calls.length;calls.push(options.timeoutMs);assert.ok(responses[index],'Unexpected extra model call');
    const duration=durations[index];
    now+=index===advanceBeyondTotalAt?900001:Math.min(duration,options.timeoutMs);
    if(index===cancelAt)controller.abort();
    return{code:0,stdout:duration<=options.timeoutMs?events(responses[index],index):'',stderr:'',timedOut:duration>options.timeoutMs,cancelled:false,overflow:false};
  });
  return{promise,calls,directory};
}
try {
  const result = await generateReviewedDiscussion(job,{bin:'never-executed-test-runner',env:{}},root,new AbortController().signal,async (_bin,args,options) => {
    assert.ok(args.includes('--ephemeral') && args.includes('read-only'));
    const index = caps.length; caps.push(options.timeoutMs);
    const duration = index === 0 ? 1000 : 100000;
    now += Math.min(duration, options.timeoutMs);
    return {code:0,stdout:duration <= options.timeoutMs ? events(index === 0 ? candidate : review,index) : '',stderr:'',timedOut:duration > options.timeoutMs,cancelled:false,overflow:false};
  });
  assert.deepEqual(caps,[120000,180000],'Independent review has a bounded 180s cap rather than the failed 90s cap');
  assert.equal(result.answerReview.checkedPairs,190);
  assert.equal(result.answerReview.questionSha256,hash(candidate.questions));
  assert.equal(result.questions.length,20);
  const revised={...candidate,questions:candidate.questions.map((pair,i)=>i===1?{ru:'Какая цена развития кажется вам слишком высокой?',hy:'Զարգացման ո՞ր գինն է ձեզ չափազանց բարձր թվում։'}:pair)};
  const twice={...revised,questions:revised.questions.map((pair,i)=>i===2?{ru:'Какая привычка мешает замечать собственный рост?',hy:'Ո՞ր սովորությունն է խանգարում նկատել սեփական աճը։'}:pair)};
  const conflict=(a,b)=>[{a,b,replaceIndexes:[b],reason:'Один и тот же обычный ответ подходит к обоим вопросам.'}];
  const six=[candidate,audit(candidate.questions,conflict(1,2)),revised,audit(revised.questions,conflict(2,3)),twice,audit(twice.questions)];
  const budgets=[120000,180000,120000,180000,120000,180000];
  const stages=['candidate','review','repair-1','review-after-repair-1','repair-2','review-after-repair-2'];
  assert.equal(budgets.reduce((a,b)=>a+b,0),900000);
  const full=await runCase(six,budgets);
  const accepted=await full.promise;assert.deepEqual(full.calls,budgets);
  assert.equal(accepted.answerReview.repairRounds,2);assert.equal(accepted.answerReview.questionSha256,hash(twice.questions));
  for(let index=0;index<6;index++){
    const durations=Array(6).fill(1);durations[index]=budgets[index]+1;
    const timed=await runCase(six,durations);
    await assert.rejects(timed.promise,error=>error.message==='discussion_timeout'&&error.discussionStage===stages[index]);
    assert.equal(timed.calls.length,index+1,'A timed-out stage cannot start the next inference');
    await assert.rejects(fs.stat(path.join(timed.directory,'discussion-answer-review.json')),{code:'ENOENT'});
    const timing=JSON.parse(await fs.readFile(path.join(timed.directory,'discussion-stage-timings.json'),'utf8'));
    assert.equal(timing.timings.at(-1).stage,stages[index]);
    assert.equal(timing.timings.at(-1).errorCode,'discussion_timeout');
    assert.equal(timing.timings.at(-1).status,'failed');
    const cancelled=await runCase(six,Array(6).fill(1),{cancelAt:index});
    await assert.rejects(cancelled.promise,/discussion_unavailable/);
    assert.equal(cancelled.calls.length,index+1,'Cancellation cannot start the next inference');
  }
  const exceeded=await runCase(six,Array(6).fill(1),{advanceBeyondTotalAt:0});
  await assert.rejects(exceeded.promise,/discussion_timeout/);assert.equal(exceeded.calls.length,1);
  const privateJob = {...job, privateHostDraft:true};
  let call = 0;
  await assert.rejects(generateReviewedDiscussion(privateJob, {bin:"test",env:{}}, root, new AbortController().signal, async () => {
    const index = call++;
    return {code:0,stdout:index===0?events(candidate,index):"",stderr:"",timedOut:index===1,cancelled:false,overflow:false};
  }), e => e.discussionStage==="review" && e.privateHostDraft.topic===topic && e.privateHostDraft.questions.length===20 && !e.privateHostDraft.answerReview);
  const badHash=await runCase([candidate,{...review,questionSha256:'0'.repeat(64)}],[1,1]);
  await assert.rejects(badHash.promise,/discussion_unavailable/);
  console.log('OK manual-questions-timeout-regression: valid100s review and six bounded900s stages, timeout/cancel at each stage fail closed, stale hash rejected and190-pair provenance required; fake clock/model only');
} finally {
  Date.now = originalNow;
  await fs.rm(root,{recursive:true,force:true});
}
