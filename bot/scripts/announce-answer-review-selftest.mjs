/** Independent semantic-review protocol tests: no model, Telegram or live data. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {discussionPrompt,discussionReviewPrompt,discussionRepairPrompt,generateReviewedDiscussion, parseDiscussionResponse, parseDiscussionReview} from './announce-subscription-worker.mjs';

// Intentionally mechanical contract data, not a claim of semantic diversity.
const format='ru-hy-v2-answer-reviewed';
const topic='Комфорт против развития';
const guide={status:'discussed',format,topic,questions:Array.from({length:20},(_,i)=>({
  ru:`Как решение номер ${i+1} влияет на ваше развитие?`,
  hy:`Ինչպե՞ս է ${i+1} որոշումն ազդում ձեր զարգացման վրա։`,
})),checks:{open_ended:true,medium_difficulty:true,varied_positions:true,topic_specific:true,no_politics_religion_history:true,faithful_armenian_translation:true}};
const event=(value,n=1)=>JSON.stringify({type:'thread.started',thread_id:`20000000-0000-4000-8000-${String(n).padStart(12,'0')}`})+'\n'+JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(value)}});
const candidate=parseDiscussionResponse(event(guide),topic);
const focus="Чувство дома, тост и капсула времени";
for(const prompt of [discussionPrompt({topic,focus}),discussionReviewPrompt(candidate,focus),discussionRepairPrompt({topic,focus},candidate,{conflicts:[],qualityIssues:[{index:1}],items:[]})]){
 assert.ok(prompt.includes(focus) && prompt.includes("host brief"));
}
const digest=questions=>createHash('sha256').update(JSON.stringify(questions)).digest('hex');
const audit=(questions=guide.questions,conflicts=[])=>({status:'reviewed',questionSha256:digest(questions),comparedPairs:190,
  items:questions.map((_,i)=>({index:i+1,angle:`Отдельный предмет проверки ${i+1}`,likelyAnswer:`Вероятный конкретный ответ ${i+1}`})),
  conflicts,qualityIssues:[],checks:{all_pairs_compared:true,simple_open_topic_questions:true,faithful_armenian_translation:true,no_politics_religion_history:true},verdict:conflicts.length?'repair':'pass'});
const conflict=[{a:1,b:2,replaceIndexes:[2],reason:'Один и тот же обычный ответ подходит к обоим вопросам.'}];
const rejected=[
  {...audit(),items:audit().items.map((item,i)=>i===1?{...item,likelyAnswer:audit().items[0].likelyAnswer}:item)},
  {...audit(),items:audit().items.slice(0,19)},
  {...audit(),items:[...audit().items.slice(0,19),audit().items[0]]},
  {...audit(),checks:{...audit().checks,all_pairs_compared:false}},
  {...audit(),checks:{...audit().checks,faithful_armenian_translation:false}},
  {...audit(),conflicts:conflict},
  {...audit(),verdict:'repair'},
  {...audit(),comparedPairs:191},
  {...audit(),qualityIssues:[{index:21,reason:'Неподходящий индекс вопроса для исправления.'}],verdict:'repair'},
  {...audit(),conflicts:[{a:2,b:2,replaceIndexes:[2],reason:conflict[0].reason}],verdict:'repair'},
  {...audit(),conflicts:[{a:0,b:2,replaceIndexes:[2],reason:conflict[0].reason}],verdict:'repair'},
  {...audit(),conflicts:[{a:1,b:21,replaceIndexes:[1],reason:conflict[0].reason}],verdict:'repair'},
  {...audit(),conflicts:[...conflict,...conflict],verdict:'repair'},
  {...audit(),conflicts:[{...conflict[0],reason:''}],verdict:'repair'},
];
for(const replaceIndexes of [undefined,null,[],[0],[3],[1,1],[1.5],['1'],'1',[1,2,3]]){
 rejected.push({...audit(),conflicts:[{...conflict[0],replaceIndexes}],verdict:'repair'});
}
for(const bad of rejected)assert.throws(()=>parseDiscussionReview(event(bad,2),candidate),/discussion_unavailable/);
assert.equal(parseDiscussionReview(event(audit(),2),candidate).verdict,'pass');

const root=await fs.mkdtemp(path.join(os.tmpdir(),'vernatun-independent-answer-review-'));
const job={version:1,id:'12345678-1234-4234-9234-123456789abc',kind:'meeting-discussion',format,createdAt:Date.now(),topic,caption:'Тема: '+topic};
let caseNumber=0;
async function stageCase(responses,{controller=new AbortController(),beforeReturn}={}){
 const directory=path.join(root,String(++caseNumber));await fs.mkdir(directory);
 const calls=[];
 const done=generateReviewedDiscussion(job,{bin:'offline-fake-codex',env:{PATH:'safe'}},directory,controller.signal,async(_bin,args,options)=>{
  const index=calls.length;calls.push({args,...options});
  assert.ok(args.includes('--ephemeral')&&args.includes('read-only'));
  assert.equal(args[args.indexOf('--disable')+1],'image_generation');
  const response=responses[index];if(!response)throw Error('Unexpected extra inference');
  beforeReturn?.(index,controller);
  return {code:0,stdout:event(response.value??response,response.thread??index+1),stderr:'',timedOut:false,cancelled:false,...response.run};
 });
 return {done,directory,calls};
}
const revised={...guide,questions:guide.questions.map((pair,i)=>i===1?{ru:'Какая цена развития кажется вам слишком высокой?',hy:'Զարգացման ո՞ր գինն է ձեզ չափազանց բարձր թվում։'}:pair)};
const secondConflict=[{a:2,b:3,replaceIndexes:[3],reason:'Новый вопрос по-прежнему допускает тот же обычный ответ, что и третий.'}];
const twiceRevised={...revised,questions:revised.questions.map((pair,i)=>i===2?{ru:'Какая привычка мешает замечать собственный рост?',hy:'Ո՞ր սովորությունն է խանգարում նկատել սեփական աճը։'}:pair)};
const acceptedDirectories=new Map();
try{
 const malformed={...guide,questions:guide.questions.map((q,i)=>i===2?{...q,ru:'Тебе это интересно?'}:q)};
 const corrected=await stageCase([malformed,guide,audit()]);
 const repairedPacket=await corrected.done;
 assert.equal(corrected.calls.length,3);
 assert.ok(corrected.calls[1].input.includes('Correct this malformed draft'));
 assert.equal(repairedPacket.answerReview.checkedPairs,190);
 acceptedDirectories.set(corrected.directory,0);
 const stillMalformed=await stageCase([malformed,malformed]);
 await assert.rejects(stillMalformed.done,/discussion_unavailable/);
 assert.equal(stillMalformed.calls.length,2);
 const forgedSelfPass=await stageCase([{...guide,answerReview:{status:'passed'}},{value:audit(),run:{code:1}}]);
 await assert.rejects(forgedSelfPass.done,/discussion_unavailable/);
 assert.equal(forgedSelfPass.calls.length,2,'Generator self-declaration never releases a packet');
 const noChange=await stageCase([guide,audit(guide.questions,conflict),guide]);
 await assert.rejects(noChange.done,/discussion_unavailable/);
 assert.equal(noChange.calls.length,3,'Repair must replace the flagged pair before another review');
 const unrelated={...revised,questions:revised.questions.map((pair,i)=>i===2?{ru:'Какая привычка кажется вам особенно удобной?',hy:'Ո՞ր սովորությունն է ձեզ հատկապես հարմար թվում։'}:pair)};
 const otherChanges=await stageCase([guide,audit(guide.questions,conflict),unrelated]);
 await assert.rejects(otherChanges.done,/discussion_unavailable/);
 const staleHash=await stageCase([guide,audit(guide.questions,conflict),revised,audit(guide.questions)]);
 await assert.rejects(staleHash.done,/discussion_unavailable/);
 const reusedThread=await stageCase([guide,audit(guide.questions,conflict),revised,{value:audit(revised.questions),thread:2}]);
 await assert.rejects(reusedThread.done,/discussion_unavailable/);
 const cancelAfterRepair=await stageCase([guide,audit(guide.questions,conflict),revised],{beforeReturn:(i,c)=>{if(i===2)c.abort();}});
 await assert.rejects(cancelAfterRepair.done,/discussion_unavailable/);
 assert.equal(cancelAfterRepair.calls.length,3,'Cancellation prevents the final-review inference');
 const controller=new AbortController();controller.abort();
 const cancelledBefore=await stageCase([],{controller});
 await assert.rejects(cancelledBefore.done,/discussion_unavailable/);
 assert.equal(cancelledBefore.calls.length,0);
 const twoRounds=await stageCase([guide,audit(guide.questions,conflict),revised,audit(revised.questions,secondConflict),twiceRevised,audit(twiceRevised.questions)]);
 const accepted=await twoRounds.done;
 acceptedDirectories.set(twoRounds.directory,2);
 assert.equal(twoRounds.calls.length,6,'Two repairs each require a fresh full-set review');
 assert.equal(accepted.answerReview.repairRounds,2);
 assert.equal(accepted.answerReview.questionSha256,digest(twiceRevised.questions));
 assert.deepEqual(accepted.questions,twiceRevised.questions);
 const aRevised={...guide,questions:guide.questions.map((pair,i)=>i===0?revised.questions[1]:pair)};
 const bothRevised={...aRevised,questions:aRevised.questions.map((pair,i)=>i===1?twiceRevised.questions[2]:pair)};
 for(const [replaceIndexes,changed] of [[[1],aRevised],[[1,2],bothRevised]]){
  const selected=[{...conflict[0],replaceIndexes}];
  const choice=await stageCase([guide,audit(guide.questions,selected),changed,audit(changed.questions)]);
  const output=await choice.done;acceptedDirectories.set(choice.directory,1);
  assert.equal(choice.calls.length,4);
  assert.deepEqual(output.questions,changed.questions,'Repair must honor reviewer-selected earlier or both endpoints');
  assert.ok(choice.calls[2].input.includes('EXACTLY these indexes: '+replaceIndexes.join(', ')));
  for(let i=0;i<20;i++)if(!replaceIndexes.includes(i+1))assert.deepEqual(output.questions[i],guide.questions[i]);
 }
 const wrongEndpoint=await stageCase([guide,audit(guide.questions,[{...conflict[0],replaceIndexes:[1]}]),revised]);
 await assert.rejects(wrongEndpoint.done,/discussion_unavailable/);
 assert.equal(wrongEndpoint.calls.length,3,'Selecting endpoint A must not fall back to replacing endpoint B');
 const capped=await stageCase([guide,audit(guide.questions,conflict),revised,audit(revised.questions,secondConflict),twiceRevised,audit(twiceRevised.questions,conflict)]);
 await assert.rejects(capped.done,{message:'discussion_unavailable',overlap:true,discussionStage:'review-after-repair-2'});
 assert.equal(capped.calls.length,6,'Remaining conflicts after two repairs must not start a third repair');
 const cancelSecond=await stageCase([guide,audit(guide.questions,conflict),revised,audit(revised.questions,secondConflict),twiceRevised],{beforeReturn:(i,c)=>{if(i===4)c.abort();}});
 await assert.rejects(cancelSecond.done,/discussion_unavailable/);
 assert.equal(cancelSecond.calls.length,5,'Cancellation after second repair blocks its final review');
 const oldNow=Date.now;let fakeNow=1000000;
 try{
  Date.now=()=>fakeNow;
  const totalBudget=await stageCase([guide],{beforeReturn:()=>{fakeNow+=900001;}});
  await assert.rejects(totalBudget.done,/discussion_timeout/);
  assert.equal(totalBudget.calls.length,1);
 }finally{Date.now=oldNow;}
 for(const name of await fs.readdir(root)){
  const file=path.join(root,name,'discussion-answer-review.json');
  if(acceptedDirectories.has(path.join(root,name)))assert.equal(JSON.parse(await fs.readFile(file,'utf8')).repairRounds,acceptedDirectories.get(path.join(root,name)));
  else await assert.rejects(fs.stat(file),{code:'ENOENT'});
 }
 console.log('OK announce-answer-review-selftest: strict audit schema and explicit A/B/both endpoint selection, generator cannot self-approve, exact bounded two-round repair+final review, stale hash/reused thread rejection, stage cancellation and900s total budget fail closed; injected model only');
}finally{await fs.rm(root,{recursive:true,force:true});}
