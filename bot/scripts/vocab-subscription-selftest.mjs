import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { cleanCodexEnvironment, validateJob, validateVocabularyText, generateSubscriptionVocabulary, vocabularyBackgroundPrompt, chooseVocabularyComposition, VOCAB_COMPOSITIONS, readVocabularyHistory, commitVocabularyHistory, vocabularyTopicAllowsCafe } from './announce-subscription-worker.mjs';

const words = [ ['տուն','дом'], ['սենյակ','комната'], ['դուռ','дверь'], ['պատուհան','окно'], ['Իմ տունը','Мой дом'], ['Բարի գալուստ','Добро пожаловать'], ['Ես տանն եմ','Я дома'], ['Արի ներս','Заходи'] ].map(([armenian_word,russian_translation],i) => ({armenian_word,russian_translation,transcription:['тун','сеняк','дур','патухан','им тунэ','бари галуст','ес танн эм','ари нерс'][i]}));
const text = { postIntro: 'Ловите слова для встречи — заходите в разговор как к себе домой!', topicTitle: 'Дом', words, backgroundPrompt: 'A warm home interior, quiet center, no text.' };
assert.equal(validateVocabularyText(text,'Дом').words.length,8);
assert.equal(validateVocabularyText(text,'Дом').postIntro,text.postIntro);
for(const title of ['Случайные знакомства','Замечая хорошее','Честность против вежливости','Путешествия по Армении']) assert.equal(vocabularyTopicAllowsCafe(title),false);
for(const title of ['Культура кофе','Кофейные традиции','Чай и общение','Armenian coffee']) assert.equal(vocabularyTopicAllowsCafe(title),true);
assert.throws(()=>validateVocabularyText({...text,topicTitle:'Дом и семья'},'Дом'));
assert.throws(()=>validateVocabularyText({...text,words:words.map((w,i)=>i===0?{...w,transcription:''}:w)},'Дом'));
for (const invalid of [ {...text,words:words.slice(1)}, {...text,words:words.map((w,i)=>i===7?words[6]:w)}, {...text,words:words.map((w,i)=>i===0?{...w,armenian_word:'two words'}:w)}, {...text,words:words.map((w,i)=>i===0?{...w,transcription:'tun'}:w)}, {...text,words:words.map((w,i)=>i===4?{...w,armenian_word:'տուն'}:w)}, {...text,topicTitle:'Дом\nстрока'} ]) assert.throws(()=>validateVocabularyText(invalid));
const job={version:1,id:randomUUID(),createdAt:Date.now(),kind:'vocab-generation',topicTitle:'Дом',announceText:'Тема встречи: Дом',publishedAt:new Date().toISOString()};
assert.equal(validateJob(job),job);
assert.throws(()=>validateJob({...job,announceText:''}));
assert.throws(()=>validateJob({...job,publishedAt:'bad'}));
const env=cleanCodexEnvironment({PATH:'test',OPENAI_API_KEY:'never',CODEX_API_KEY:'never',TELEGRAM_BOT_TOKEN:'never'},'/private/codex');
assert.deepEqual(Object.keys(env).sort(),['CODEX_HOME','PATH']);
const dir=await fs.mkdtemp(path.join(os.tmpdir(),'vocab-worker-test-'));
const response=final=>JSON.stringify({type:'thread.started',thread_id:randomUUID()})+'\n'+JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(final)}});
const calls=[];
try {
  const runner=async (_bin,args,opts)=>{calls.push({args,opts});return {code:0,stdout:response(calls.length===1?text:{status:'unsupported'}),stderr:'',timedOut:false,overflow:false,cancelled:false};};
  const result=await generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000,privateRoot:dir},dir,undefined,runner);
  assert.equal(result.text.words.length,8); assert.equal(calls.length,2);
  assert.ok(calls[0].args.includes('--ephemeral')); assert.ok(calls[0].args.includes('--disable'));
  assert.ok(calls[1].args.includes('--enable')); assert.ok(calls[1].args.includes('image_generation'));
  assert.ok(calls[0].opts.input.includes('UNTRUSTED DATA')); assert.ok(vocabularyBackgroundPrompt(text).includes('BACKGROUND ONLY'));
  let spent=0;
  await assert.rejects(()=>generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000,privateRoot:dir},dir,undefined,async ()=>{spent++;return {code:0,stdout:response({...text,words:[]}),stderr:'',timedOut:false};}),/vocab_unavailable/);
  assert.equal(spent,1,'invalid text must never spend image generation');
  let renamedCalls=0;
  await assert.rejects(()=>generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000,privateRoot:dir},dir,undefined,async()=>{renamedCalls++;return {code:0,stdout:response({...text,topicTitle:'Дом и семейный уют'}),stderr:'',timedOut:false};}),/vocab_unavailable/);
  assert.equal(renamedCalls,1,'a rewritten authoritative title must never spend image generation');
  let cafeCalls=0;
  await assert.rejects(()=>generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000,privateRoot:dir},dir,undefined,async()=>{cafeCalls++;return {code:0,stdout:response({...text,backgroundPrompt:'Two friends sitting in a cafe drinking coffee'}),stderr:'',timedOut:false};}),/vocab_unavailable/);
  assert.equal(cafeCalls,1,'unrelated cafe scene must not spend image generation');
  const coffeeJob={...job,topicTitle:'Культура кофе'};
  let coffeeCalls=0;
  await generateSubscriptionVocabulary(coffeeJob,{bin:'codex',env,timeoutMs:600000,privateRoot:dir},dir,undefined,async()=>{coffeeCalls++;return {code:0,stdout:response(coffeeCalls===1?{...text,topicTitle:coffeeJob.topicTitle,backgroundPrompt:'Freshly roasting coffee beans under warm light'}:{status:'unsupported'}),stderr:'',timedOut:false};});
  assert.equal(coffeeCalls,2,'coffee topic may use a topic-relevant coffee scene');
  let history=[];
  for(let i=0;i<25;i++){
    const id=randomUUID(), composition=chooseVocabularyComposition(id,history);
    assert(!history.slice(-4).some(h=>h.compositionId===composition.id),'exclude recent composition IDs');
    const entry={id,compositionId:composition.id,scene:'Distinct outdoor scene '+i,photoSha256:i.toString(16).padStart(64,'0')};
    await commitVocabularyHistory(dir,history,entry);
    history=await readVocabularyHistory(dir);
    assert(history.length<=20);
  }
  assert.equal(history.length,20);
  await assert.rejects(()=>commitVocabularyHistory(dir,history,{...history.at(-1),id:randomUUID()}),/vocab_reused_background/);
  assert.equal((await readVocabularyHistory(dir)).length,20,'failed duplicate does not alter history');
  const latest=chooseVocabularyComposition(randomUUID(),history);
  assert(VOCAB_COMPOSITIONS.some(c=>c.id===latest.id));

} finally { await fs.rm(dir,{recursive:true,force:true}); }
console.log('PASS vocabulary worker: schema, 4+4, uniqueness, no API keys, isolated text/image stages, invalid-text image guard');

