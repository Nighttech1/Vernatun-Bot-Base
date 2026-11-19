#!/usr/bin/env node
// One explicit subscription image-generation smoke test; never sends Telegram messages.
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { generateSubscriptionVocab, validSubscriptionWords } from '../dist/modules/vocabRenderer/subscriptionVocab.js';
import { renderSubscriptionVocabCard } from '../dist/modules/vocabRenderer/renderSubscriptionVocabCard.js';

const topicTitle='Путешествия по Армении';
const output=path.resolve(process.argv[2]||'/tmp/vernatun-vocab-live-smoke');
assert(output.startsWith('/tmp/vernatun-vocab-live-'),'Unexpected smoke output directory');
const queueRoot=process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim()||'/var/lib/vernatun-announce';
const status=JSON.parse(await fs.readFile(path.join(queueRoot,'worker-status.json'),'utf8'));
assert(status.ready===true && status.busy===false && Date.now()-status.updatedAt<45000,'Subscription worker must be ready and idle before smoke');
const source=`Тема: ${topicTitle}\nРазговорная встреча: как выбирать маршрут, дорогу и интересные места для путешествия.\nЭто контролируемая техническая проверка без публикации в Telegram.`;
const generated=await generateSubscriptionVocab(source,new Date().toISOString(),{topicTitle,timeoutMs:12*60_000});
assert(generated.ok,generated.ok?undefined:generated.error);
assert.equal(generated.topicTitle,topicTitle);
assert(validSubscriptionWords(generated.words),'Invalid pronunciation or 4+4 vocabulary schema');
const card=await renderSubscriptionVocabCard(generated.words,generated.photo,topicTitle);
assert(card.ok,card.ok?undefined:card.error);
await fs.mkdir(output,{recursive:true,mode:0o770});
await fs.writeFile(path.join(output,'native-background.png'),generated.photo);
await fs.writeFile(path.join(output,'live-vocabulary-card.png'),card.png);
await fs.writeFile(path.join(output,'live-card.html'),card.html);
await fs.writeFile(path.join(output,'live-generation.json'),JSON.stringify({topicTitle,words:generated.words,jobId:generated.jobId,nativeImageGeneration:true,telegramPublished:false,generatedAt:new Date().toISOString()},null,2));
console.log('LIVE_SUBSCRIPTION_VOCAB_SMOKE_OK',JSON.stringify({topicTitle,words:generated.words.length,output,telegramPublished:false}));
