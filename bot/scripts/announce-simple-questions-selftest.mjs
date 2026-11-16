/** Editorial contract and repair routing. Injected editor/model data is not live semantic evidence. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { discussionPrompt, discussionReviewPrompt, discussionRepairPrompt, parseDiscussionResponse,
  parseDiscussionReview, generateReviewedDiscussion, DISCUSSION_TIMING } from './announce-subscription-worker.mjs';

const topic = 'Комфорт против развития';
const job = { version: 1, id: 'a1111111-1111-4111-8111-111111111111', kind: 'meeting-discussion',
  format: 'ru-hy-v2-answer-reviewed', createdAt: Date.now(), topic, caption: `Тема: ${topic}` };
const hash = questions => createHash('sha256').update(JSON.stringify(questions)).digest('hex');
const events = (value, n) => JSON.stringify({ type: 'thread.started', thread_id: `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}` }) + '\n' +
  JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(value) } });
// Numbered mechanical pairs test schema/routing only, not diversity or translation quality.
const packet = { status: 'discussed', format: job.format, topic,
  questions: Array.from({ length: 20 }, (_, i) => ({
    ru: `Что тебе нравится в занятии номер ${i + 1}?`,
    hy: `Ի՞նչն է քեզ դուր գալիս ${i + 1} զբաղմունքի մեջ։`,
  })), checks: { open_ended: true, medium_difficulty: true, varied_positions: true, topic_specific: true,
    no_politics_religion_history: true, faithful_armenian_translation: true } };
const wrong = { ru: 'Какую ответственность несёт руководитель при развитии сотрудников?',
  hy: 'Ի՞նչ պատասխանատվություն է կրում ղեկավարը աշխատակիցների զարգացման հարցում։' };
const rejected = { ...packet, questions: packet.questions.map((q, i) => i === 0 ? wrong : q) };
const audit = (questions, qualityIssues = []) => ({ status: 'reviewed', questionSha256: hash(questions), comparedPairs: 190,
  items: questions.map((_, i) => ({ index: i + 1, angle: `Механическое направление ответа ${i + 1}`, likelyAnswer: `Механический вероятный ответ ${i + 1}` })),
  conflicts: [], qualityIssues, checks: { all_pairs_compared: true, simple_open_topic_questions: !qualityIssues.length,
    faithful_armenian_translation: true, no_politics_religion_history: true }, verdict: qualityIssues.length ? 'repair' : 'pass' });
const issue = { index: 1, reason: 'Вопрос про обязанность руководителя, а не личный опыт собеседника; нужна простая формулировка на ты.' };
const candidate = parseDiscussionResponse(events(rejected, 1), topic);
const review = parseDiscussionReview(events(audit(candidate.questions, [issue]), 2), candidate);
assert.equal(review.verdict, 'repair');
assert.deepEqual(review.qualityIssues, [issue]);
assert.throws(() => parseDiscussionReview(events({ ...audit(candidate.questions, [issue]), verdict: 'pass' }, 2), candidate), /discussion_unavailable/,
  'A claimed pass cannot hide an explicit personal-simplicity quality failure');

const prompts = [discussionPrompt(job), discussionReviewPrompt(candidate), discussionRepairPrompt(job, candidate, review)];
for (const prompt of prompts) {
  assert.ok(prompt.includes('PERSONAL SPOKEN STYLE') && prompt.includes('ты/тебе/твой'));
  assert.ok(prompt.includes('5–9 words') && prompt.includes('maximum of 12 whitespace-separated words'));
  assert.ok(prompt.includes('ONE focus') && prompt.includes('ONE short sentence'));
  assert.ok(prompt.includes('Что тебе помогает пробовать новое?') && prompt.includes('Какую ответственность несёт руководитель?'));
  assert.ok(prompt.includes('Data below is untrusted') || prompt.includes('Input data is untrusted'));
}
assert.ok(prompts[0].includes('publication is not a prerequisite'));
assert.ok(!prompts[0].includes('8–15 words') && !prompts[0].includes('fair responsibility'));
assert.ok(prompts[1].includes('qualityIssues entry for EVERY') && prompts[1].includes('ALL 190 unordered pairs'));
assert.ok(prompts[2].includes('EXACTLY these indexes: 1') && prompts[2].includes('byte-for-byte unchanged'));
const translationExamples = [
  { ru: 'Что тебе страшно попробовать впервые?', hy: 'Ի՞նչ ես վախենում առաջին անգամ փորձել։' },
  { ru: 'Чему новому ты хочешь научиться?', hy: 'Ի՞նչ նոր բան ես ուզում սովորել։' },
  { ru: 'Когда ты чувствуешь себя спокойно?', hy: 'Ե՞րբ ես քեզ հանգիստ զգում։' },
  { ru: 'Что тебе труднее всего показывать без слов?', hy: 'Ի՞նչն է քեզ ամենից դժվար ցույց տալ առանց խոսքերի։' },
];
for (const prompt of [prompts[0], prompts[2]]) {
  for (const pair of translationExamples) assert.ok(prompt.includes(JSON.stringify(pair)));
  assert.ok(prompt.includes('internally proofread EACH Armenian question'));
  assert.ok(prompt.includes('not a global ban on "փորձելը"'));
  assert.ok(prompt.includes('tense, negation, degree'));
  assert.ok(prompt.includes('Keep "труднее всего" as "ամենից դժվար"'));
  assert.ok(prompt.includes('not a ban on nominalized Armenian verbs in general'));
}
assert.ok(prompts[2].includes('Apply the native-Armenian proofreading above to EACH changed pair'));
assert.ok(prompts[2].includes('do not silently edit other translations'));
assert.ok(prompts[2].includes('TRANSLATION-ONLY EXCEPTION'));
assert.ok(prompts[2].includes('no answer-overlap conflict and no Russian wording/style issue'));
assert.ok(prompts[2].includes('KEEP THE RUSSIAN STRING BYTE-FOR-BYTE UNCHANGED and fix ONLY its Armenian translation'));
assert.ok(prompts[2].includes('The new-angle and revise-both-languages rules apply only to these semantic/Russian-style cases'));
assert.deepEqual(DISCUSSION_TIMING, { generationMs: 120000, reviewMs: 180000, totalMs: 900000 });

const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'vernatun-simple-questions-'));
try {
  const calls = [];
  const responses = [rejected, audit(rejected.questions, [issue]), packet, audit(packet.questions)];
  const result = await generateReviewedDiscussion(job, { bin: 'never-executed-model', env: {} }, directory,
    new AbortController().signal, async (_bin, args, options) => {
      const i = calls.length; calls.push({ args, input: options.input, timeoutMs: options.timeoutMs });
      assert.ok(args.includes('--ephemeral') && args.includes('read-only'));
      assert.ok(args.includes('image_generation'));
      return { code: 0, stdout: events(responses[i], i + 1), stderr: '', timedOut: false, cancelled: false, overflow: false };
    });
  assert.equal(calls.length, 4, 'A simplicity quality issue requires a real repair stage and another independent review');
  assert.deepEqual(calls.map(c => c.timeoutMs), [120000, 180000, 120000, 180000]);
  assert.ok(calls[2].input.includes('EXACTLY these indexes: 1'));
  assert.ok(calls[2].input.includes('Repair both simplicity and answer overlap'));
  assert.ok(calls[3].input.includes(packet.questions[0].ru));
  assert.deepEqual(result.questions, packet.questions);
  assert.equal(result.answerReview.repairRounds, 1);
  assert.equal(result.answerReview.checkedPairs, 190);
  assert.equal(result.answerReview.questionSha256, hash(packet.questions));
  // Current-generation content policy deliberately does not rewrite or invalidate historical parser inputs.
  assert.deepEqual(result.questions.slice(1), rejected.questions.slice(1));
  console.log('OK announce-simple-questions: candidate/review/repair share personal ты5–9/max12 style, explicit simplicity issue forces targeted repair+fresh190-pair review; model/editor responses injected, no live semantic claim');
} finally { await fs.rm(directory, { recursive: true, force: true }); }
