import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { cleanCodexEnvironment, validateJob, validateVocabularyText, generateSubscriptionVocabulary, vocabularyBackgroundPrompt } from './announce-subscription-worker.mjs';

const words = [ ['տուն','дом'], ['սենյակ','комната'], ['դուռ','дверь'], ['պատուհան','окно'], ['Իմ տունը','Мой дом'], ['Բարի գալուստ','Добро пожаловать'], ['Ես տանն եմ','Я дома'], ['Արի ներս','Заходи'] ].map(([armenian_word,russian_translation]) => ({armenian_word,russian_translation,transcription:''}));
const text = { topicTitle: 'Дом', words, backgroundPrompt: 'A warm home interior, quiet center, no text.' };
assert.equal(validateVocabularyText(text).words.length,8);
for (const invalid of [ {...text,words:words.slice(1)}, {...text,words:words.map((w,i)=>i===7?words[6]:w)}, {...text,words:words.map((w,i)=>i===0?{...w,armenian_word:'two words'}:w)}, {...text,words:words.map((w,i)=>i===0?{...w,transcription:'tun'}:w)}, {...text,words:words.map((w,i)=>i===4?{...w,armenian_word:'տուն'}:w)}, {...text,topicTitle:'Дом\nстрока'} ]) assert.throws(()=>validateVocabularyText(invalid));
const job={version:1,id:randomUUID(),createdAt:Date.now(),kind:'vocab-generation',announceText:'Тема встречи: Дом',publishedAt:new Date().toISOString()};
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
  const result=await generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000},dir,undefined,runner);
  assert.equal(result.text.words.length,8); assert.equal(calls.length,2);
  assert.ok(calls[0].args.includes('--ephemeral')); assert.ok(calls[0].args.includes('--disable'));
  assert.ok(calls[1].args.includes('--enable')); assert.ok(calls[1].args.includes('image_generation'));
  assert.ok(calls[0].opts.input.includes('UNTRUSTED DATA')); assert.ok(vocabularyBackgroundPrompt(text).includes('BACKGROUND ONLY'));
  let spent=0;
  await assert.rejects(()=>generateSubscriptionVocabulary(job,{bin:'codex',env,timeoutMs:600000},dir,undefined,async ()=>{spent++;return {code:0,stdout:response({...text,words:[]}),stderr:'',timedOut:false};}),/vocab_unavailable/);
  assert.equal(spent,1,'invalid text must never spend image generation');
} finally { await fs.rm(dir,{recursive:true,force:true}); }
console.log('PASS vocabulary worker: schema, 4+4, uniqueness, no API keys, isolated text/image stages, invalid-text image guard');
