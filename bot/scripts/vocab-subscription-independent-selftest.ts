import assert from "node:assert/strict";
import "./vocab-topic-selftest.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createSubscriptionVocabFlow } from "../src/modules/vocabRenderer/registerVocabRenderer.js";
import { generateSubscriptionVocab, validSubscriptionWords } from "../src/modules/vocabRenderer/subscriptionVocab.js";
import type { VocabWordEntry } from "../src/modules/vocabRenderer/vocabWord.js";
const words: VocabWordEntry[] = [
  ["տուն", "дом"], ["սենյակ", "комната"], ["պատուհան", "окно"], ["դուռ", "дверь"],
  ["իմ տունը", "мой дом"], ["մեծ սենյակ", "большая комната"], ["բաց պատուհան", "открытое окно"], ["փակ դուռ", "закрытая дверь"],
].map(([armenian_word, russian_translation],i) => ({ armenian_word: armenian_word!, russian_translation: russian_translation!, transcription: ["тун","сеняк","патухан","дур","им тунэ","мец сеняк","бац патухан","пак дур"][i]! }));
const cloneWords = () => words.map(word => ({ ...word }));
const pause = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));
const root = await fs.mkdtemp(path.join(os.tmpdir(), "vernatun-independent-vocab-"));
let assertions = 0;
const checked = (value: unknown, message: string) => { assert.ok(value, message); assertions++; };
try {
  checked(validSubscriptionWords(words), "the valid fixture must be accepted");
  checked(!validSubscriptionWords(words.map((w,i)=>i===0?{...w,transcription:""}:w)), "missing Cyrillic pronunciation must fail");
  const mutations: Array<(value: VocabWordEntry[]) => void> = [
    value => { value.pop(); },
    value => { value[0]!.armenian_word = "house"; },
    value => { value[0]!.russian_translation = "house"; },
    value => { value[1]!.armenian_word = value[0]!.armenian_word; },
    value => { value[1]!.russian_translation = value[0]!.russian_translation; },
    value => { value[0]!.armenian_word += "\n"; },
    value => { value[0]!.russian_translation += "\u2028"; },
    value => { value[0]!.transcription = "tun"; },
    value => { value[0]!.armenian_word = "իմ տունը"; },
    value => { value[4]!.armenian_word = "տուն"; },
    value => { value[4]!.russian_translation = "я".repeat(121); },
  ];
  for (const mutate of mutations) { const candidate = cloneWords(); mutate(candidate); checked(!validSubscriptionWords(candidate), "malformed vocabulary must fail closed"); }
  const image = await sharp({ create: { width: 512, height: 512, channels: 3, background: "#795432" } }).png({ compressionLevel: 0 }).toBuffer();
  const source = { announceText: "Тема: Дом и уют\nДата: 21 ноября", publishedAt: "2026-11-16T18:00:00.000Z" };
  async function callerCase(mutate: (result: any) => void, options: { cancel?: boolean; timeout?: boolean } = {}) {
    const queueRoot = await fs.mkdtemp(path.join(root, "case-"));
    await fs.mkdir(path.join(queueRoot, "queue")); await fs.mkdir(path.join(queueRoot, "results"));
    await fs.writeFile(path.join(queueRoot, "worker-status.json"), JSON.stringify({ version: 1, ready: true, updatedAt: Date.now() }));
    const controller = new AbortController();
    const pending = generateSubscriptionVocab(source.announceText, source.publishedAt, { queueRoot, timeoutMs: options.timeout ? 200 : 2000, pollMs: 5, signal: controller.signal });
    let names: string[] = [];
    for (let i = 0; i < 100; i++) { names = (await fs.readdir(path.join(queueRoot, "queue"))).filter(name => name.endsWith(".json")); if (names.length) break; await pause(); }
    checked(names.length === 1, "caller writes one filesystem job");
    const job = JSON.parse(await fs.readFile(path.join(queueRoot, "queue", names[0]!), "utf8"));
    assert.equal(job.kind, "vocab-generation"); assert.equal(job.announceText, source.announceText); assert.equal(job.publishedAt, source.publishedAt);
    assert.deepEqual(Object.keys(job).sort(), ["version", "id", "kind", "createdAt", "announceText", "publishedAt", "topicTitle", "introPrompt"].sort()); assertions += 4;
    if (options.cancel) controller.abort();
    else if (!options.timeout) {
      await fs.writeFile(path.join(queueRoot, "results", `${job.id}.photo.png`), image);
      const result = { version: 1, id: job.id, kind: "vocab-generation", ok: true, builtInImageGeneration: true, photoFile: `${job.id}.photo.png`, topicTitle: "Дом и уют", words: cloneWords() };
      mutate(result);
      await fs.writeFile(path.join(queueRoot, "results", `${job.id}.json`), JSON.stringify(result));
    }
    const value = await pending;
    if (options.cancel || options.timeout) checked((await fs.readdir(path.join(queueRoot, "queue"))).includes(`${job.id}.cancel`), "unfinished request leaves cancellation marker");
    return value;
  }
  checked((await callerCase(() => {})).ok, "valid result is returned");
  for (const mutate of [
    (value: any) => { value.kind = "generation"; },
    (value: any) => { value.id = "11111111-1111-4111-8111-111111111111"; },
    (value: any) => { value.builtInImageGeneration = false; },
    (value: any) => { value.photoFile = "../../outside.png"; },
    (value: any) => { value.words = value.words.slice(0, 7); },
    (value: any) => { value.topicTitle = "Дом\nНовая строка"; },
    (value: any) => { value.ok = false; value.error = "generation_failed"; },
  ]) checked(!(await callerCase(mutate)).ok, "invalid worker response does not return any image");
  checked(!(await callerCase(() => {}, { cancel: true })).ok, "cancellation returns failure without fallback");
  checked(!(await callerCase(() => {}, { timeout: true })).ok, "timeout returns failure without fallback");
  const messages: Array<{ kind: string; extra?: any; image?: any }> = [];
  const bot = { telegram: {
    sendMessage: async (_uid: number, _text: string, extra?: any) => { messages.push({ kind: "text", extra }); return {}; },
    sendPhoto: async (_uid: number, photo: any, extra?: any) => { messages.push({ kind: "photo", extra, image: photo }); return {}; },
  } };
  let loaded: typeof source | null = source, generations = 0, publications = 0;
  let releaseGenerate: (() => void) | undefined;
  let generationGate: Promise<void> | undefined;
  const deps = {
    load: async () => loaded,
    generate: async (_text: string, _date: string, opts: any) => {
      generations++;
      if (generationGate) await generationGate;
      return opts.signal.aborted ? { ok: false as const, error: "cancelled" } : { ok: true as const, jobId: "job", postIntro: "Ловите слова для нашей встречи!", topicTitle: "Дом и уют", words: cloneWords(), photo: image };
    },
    render: async () => ({ ok: true as const, png: image, html: "<html></html>" }),
    publish: async (_telegram: any, _env: any, payload: any) => { publications++; assert.deepEqual(payload.imagePng, image); return { ok: true as const, sent: 1 }; },
  };
  const flow = createSubscriptionVocabFlow(bot as any, {} as any, deps);
  const lastId = () => {
    const record = [...messages].reverse().find(message => message.extra?.reply_markup?.inline_keyboard);
    return record!.extra.reply_markup.inline_keyboard[0][0].callback_data.split(":")[1];
  };
  loaded = null; await flow.start(42); checked(generations === 0, "no published source means no model request");
  loaded = source;
  generationGate = new Promise<void>(resolve => { releaseGenerate = resolve; });
  const first = flow.start(42);
  for (let i = 0; i < 100 && generations === 0; i++) await pause();
  const cancelledId = lastId();
  await flow.start(42); checked(generations === 1, "second tap cannot enter generation");
  checked(flow.cancel(42, cancelledId), "in-flight cancellation matches its own ID");
  releaseGenerate!(); await first; generationGate = undefined;
  checked(!messages.some(message => message.kind === "photo"), "cancelled generation cannot deliver a preview");
  checked(!(await flow.approve(42, cancelledId)), "cancelled generation cannot be approved");
  await flow.start(42); const oldId = lastId();
  await flow.start(42); const freshId = lastId();
  checked(oldId !== freshId, "new preview gets a new identity");
  checked(!(await flow.approve(42, oldId)), "stale preview cannot publish new content");
  checked(!(await flow.approve(43, freshId)), "another admin cannot approve this preview");
  const accepted = await Promise.all([flow.approve(42, freshId), flow.approve(42, freshId)]);
  checked(accepted.filter(Boolean).length === 1 && publications === 1, "concurrent approval publishes at most once");
  checked(!(await flow.approve(42, freshId)), "consumed preview remains consumed");
  console.log(`OK independent subscription vocabulary checks (${assertions} assertions; no network/model/Telegram calls)`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
