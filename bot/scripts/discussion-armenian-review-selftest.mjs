/** Native-HY prompt and independent-review routing; injected model, no live linguistic claim. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {discussionPrompt,discussionRepairPrompt,parseDiscussionReview,generateReviewedDiscussion} from './announce-subscription-worker.mjs';

const format='ru-hy-v2-answer-reviewed',topic='Комфорт против развития';
const job={version:1,id:'a9999999-9999-4999-8999-999999999999',kind:'meeting-discussion',format,topic,caption:`Тема: ${topic}`,createdAt:Date.now()};
const hash=questions=>createHash('sha256').update(JSON.stringify(questions)).digest('hex');
// Mechanical neighboring questions are not asserted to be semantically diverse.
const bad={status:'discussed',format,topic,questions:Array.from({length:20},(_,i)=>({ru:`Что тебе нравится в занятии номер ${i+1}?`,hy:`Ի՞նչն է քեզ դուր գալիս ${i+1} զբաղմունքի մեջ։`})),checks:{open_ended:true,medium_difficulty:true,varied_positions:true,topic_specific:true,no_politics_religion_history:true,faithful_armenian_translation:true}};
bad.questions[2]={ru:'Что тебе страшно попробовать впервые?',hy:'Ի՞նչն է ամենասարսափելին առաջին անգամ փորձելը։'};
const fixed={...bad,questions:bad.questions.map((q,i)=>i===2?{...q,hy:'Ի՞նչ ես վախենում առաջին անգամ փորձել։'}:q)};
const fixedAgain={...fixed,questions:fixed.questions.map((q,i)=>i===2?{...q,hy:'Ո՞ր նոր բանը փորձելն է քեզ վախեցնում։'}:q)};
const issue={index:3,reason:'Армянский перевод требует естественной конструкции вопроса, исправить только язык третьей пары.'};
const review=(questions,faithful)=>({status:'reviewed',questionSha256:hash(questions),comparedPairs:190,
  items:questions.map((_,i)=>({index:i+1,angle:`Механическое направление ответа ${i+1}`,likelyAnswer:`Механический вероятный ответ ${i+1}`})),
  conflicts:[],qualityIssues:faithful?[]:[issue],checks:{all_pairs_compared:true,simple_open_topic_questions:true,faithful_armenian_translation:faithful,no_politics_religion_history:true},verdict:faithful?'pass':'repair'});
const jsonl=(value,index)=>JSON.stringify({type:'thread.started',thread_id:`b9999999-9999-4999-8999-${String(index+1).padStart(12,'0')}`})+'\n'+JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}});
const badAudit=review(bad.questions,false);
assert.equal(parseDiscussionReview(jsonl(badAudit,1),bad).verdict,'repair');
assert.throws(()=>parseDiscussionReview(jsonl({...badAudit,verdict:'pass'},1),bad),/discussion_unavailable/,'False faithful check can never be contradicted by a pass verdict');
const prompts=[discussionPrompt(job),discussionRepairPrompt(job,bad,badAudit)];
const examples=[{ru:'Что тебе страшно попробовать впервые?',hy:'Ի՞նչ ես վախենում առաջին անգամ փորձել։'},{ru:'Чему новому ты хочешь научиться?',hy:'Ի՞նչ նոր բան ես ուզում սովորել։'},{ru:'Когда ты чувствуешь себя спокойно?',hy:'Ե՞րբ ես քեզ հանգիստ զգում։'}];
examples.push({ru:'Что тебе труднее всего показывать без слов?',hy:'Ի՞նչն է քեզ ամենից դժվար ցույց տալ առանց խոսքերի։'});
for(const prompt of prompts){
  for(const pair of examples)assert.ok(prompt.includes(pair.ru)&&prompt.includes(pair.hy),'Candidate and repair must share all native same-format examples');
  assert.ok(prompt.includes('internally proofread EACH Armenian question'));
  assert.ok(prompt.includes('not a global ban on "փորձելը"'),'Contextual correction must not reject grammatical uses globally');
  assert.ok(prompt.includes('exactly 20')||prompt.includes('Exactly 20'));
  assert.ok(prompt.includes('Prefer the simple spoken hardest/show pattern'));
  assert.ok(prompt.includes('Keep "труднее всего" as "ամենից դժվար"'));
  assert.ok(prompt.includes('not a ban on nominalized Armenian verbs in general'));
}
assert.ok(prompts[1].includes('EACH changed pair')&&prompts[1].includes('byte-for-byte unchanged'));
assert.ok(prompts[1].includes('TRANSLATION-ONLY EXCEPTION'));
assert.ok(prompts[1].includes('no answer-overlap conflict and no Russian wording/style issue'));
assert.ok(prompts[1].includes('KEEP THE RUSSIAN STRING BYTE-FOR-BYTE UNCHANGED and fix ONLY its Armenian translation'));
assert.ok(prompts[1].includes('The new-angle and revise-both-languages rules apply only to these semantic/Russian-style cases'));
const root=await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-native-hy-review-'));
let n=0;
async function run(responses){
  const directory=path.join(root,String(++n));await fs.mkdir(directory);const calls=[];
  const promise=generateReviewedDiscussion(job,{bin:'never-executed-model',env:{}},directory,new AbortController().signal,async(_bin,args,options)=>{
    const index=calls.length;calls.push({args,...options});assert.ok(responses[index],'No hidden extra inference or third repair');
    assert.ok(args.includes('--ephemeral')&&args.includes('read-only')&&args.includes('image_generation'));
    return{code:0,stdout:jsonl(responses[index],index),stderr:'',timedOut:false,cancelled:false,overflow:false};
  });return{promise,directory,calls};
}
try{
  const repaired=await run([bad,badAudit,fixed,review(fixed.questions,true)]);
  const result=await repaired.promise;assert.equal(repaired.calls.length,4);
  assert.deepEqual(repaired.calls.map(call=>call.timeoutMs),[120000,180000,120000,180000]);
  assert.ok(repaired.calls[2].input.includes('EXACTLY these indexes: 3'));
  assert.equal(result.questions[2].ru,bad.questions[2].ru,'A language-only repair may retain the correct Russian wording');
  for(let i=0;i<20;i++)if(i!==2)assert.deepEqual(result.questions[i],bad.questions[i],'Unflagged RU/HY pairs must be preserved');
  assert.equal(result.answerReview.checkedPairs,190);assert.equal(result.answerReview.repairRounds,1);assert.equal(result.answerReview.questionSha256,hash(fixed.questions));
  const showBad={...bad,questions:bad.questions.map((pair,i)=>i===2?{ru:'Что тебе труднее всего показывать без слов?',hy:'Ի՞նչն է քեզ համար ամենադժվարը առանց խոսքերի ցույց տալը։'}:pair)};
  const showFixed={...showBad,questions:showBad.questions.map((pair,i)=>i===2?{...pair,hy:'Ի՞նչն է քեզ ամենից դժվար ցույց տալ առանց խոսքերի։'}:pair)};
  const shown=await run([showBad,review(showBad.questions,false),showFixed,review(showFixed.questions,true)]);
  const showResult=await shown.promise;assert.equal(shown.calls.length,4);
  for(let i=0;i<20;i++){
    assert.equal(showResult.questions[i].ru,showBad.questions[i].ru,'All20 Russian strings survive a hardest/show translation-only repair');
    if(i!==2)assert.equal(showResult.questions[i].hy,showBad.questions[i].hy,'All19 unflagged Armenian strings survive');
  }
  assert.notEqual(showResult.questions[2].hy,showBad.questions[2].hy);
  assert.equal(showResult.answerReview.questionSha256,hash(showFixed.questions));
  const rejected=await run([bad,badAudit,fixed,review(fixed.questions,false),fixedAgain,review(fixedAgain.questions,false)]);
  await assert.rejects(rejected.promise,/discussion_unavailable/);
  assert.equal(rejected.calls.length,6,'Unresolved translation fails after exactly two repairs');
  await assert.rejects(fs.stat(path.join(rejected.directory,'discussion-answer-review.json')),{code:'ENOENT'});
  console.log('OK discussion-armenian-review: consistent native examples/contextual proofreading, language-only target repair preserves RU+19pairs then fresh190review, false translation after2repairs blocks release; injected model only');
}finally{
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});
}
