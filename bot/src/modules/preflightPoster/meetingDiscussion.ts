import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import type { Telegram, Context } from "telegraf";
import { DATA_DIR } from "../shared/paths.js";
import { SUBSCRIPTION_QUEUE_ROOT, type SubscriptionPhotoOptions } from "./subscriptionPhoto.js";

export const DISCUSSION_FORMAT = "ru-hy-v2-answer-reviewed" as const;
// Intentionally independent of the public announcement and broadcast targets.
export const QUESTIONS_ADMIN_CHAT_ID = -1004460503407;
export const DISCUSSION_WORKER_BUDGET_MS = 900_000;
export const DISCUSSION_WAIT_MS = 960_000;
export type DiscussionStage = "candidate" | "review" | "repair-1" | "review-after-repair-1" | "repair-2" | "review-after-repair-2" | "unknown";
export type MeetingDiscussionOptions = SubscriptionPhotoOptions & { focus?:string; privateHostDraft?: boolean; freshAngles?: boolean; onQueued?: (jobId: string) => Promise<void> };
export type MeetingDiscussionFailure = { ok: false; error: string; jobId?: string; stage?: DiscussionStage; errorCode?: string; overlap?: boolean; draft?: DiscussionDraft };
export type AnswerReview = { version: 1; status: "passed"; reviewerThreadId: string; checkedPairs: 190; questionSha256: string; repairRounds: 0 | 1 | 2 };
export type MeetingDiscussion = { format: typeof DISCUSSION_FORMAT; topic: string; questions: { ru: string; hy: string }[]; answerReview: AnswerReview };
export type DiscussionDeliveryResult = { ok: true; deliveredParts: number } | { ok: false; deliveredParts: number };
export type DiscussionOptions = SubscriptionPhotoOptions & { stateDir?: string; previewDir?:string; reviewerId?:number; readFocus?:(topic:string)=>Promise<string> };

type DiscussionDraft = Omit<MeetingDiscussion, "answerReview">;

function parseDraft(raw: unknown, expectedTopic: string): DiscussionDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { format?: unknown; topic?: unknown; questions?: unknown; answerReview?: Partial<AnswerReview> };
  if (value.format !== DISCUSSION_FORMAT || value.topic !== expectedTopic || !Array.isArray(value.questions) || value.questions.length !== 20) return null;
  const questions: MeetingDiscussion["questions"] = [];
  for (const pair of value.questions) {
    if (!pair || typeof pair !== "object" || !validLanguageLine(pair.ru, "ru") || !validLanguageLine(pair.hy, "hy")) return null;
    questions.push({ ru: pair.ru.trim(), hy: pair.hy.trim() });
  }
  const normalized = (line: string) => line.normalize("NFKC").toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]/gu, "");
  if (["ru", "hy"].some(language => new Set(questions.map(pair => normalized(pair[language as "ru" | "hy"]))).size !== 20)) return null;
  return { format: DISCUSSION_FORMAT, topic: expectedTopic, questions };
}

export function parseMeetingDiscussion(raw: unknown, expectedTopic: string): MeetingDiscussion | null {
  const draft = parseDraft(raw, expectedTopic);
  if (!draft) return null;
  const questions = draft.questions;
  const review = (raw as { answerReview?: Partial<AnswerReview> }).answerReview;
  if (!review || review.version !== 1 || review.status !== "passed" || review.checkedPairs !== 190 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(review.reviewerThreadId ?? "") ||
      ![0, 1, 2].includes(review.repairRounds ?? -1) ||
      review.questionSha256 !== createHash("sha256").update(JSON.stringify(questions)).digest("hex")) return null;
  return { format: DISCUSSION_FORMAT, topic: expectedTopic, questions, answerReview: review as AnswerReview };
}

function validLanguageLine(value: unknown, language: "ru" | "hy"): value is string {
  if (typeof value !== "string" || value.trim().length < 20 || value.length > (language === "ru" ? 150 : 230) || /\p{Cc}/u.test(value)) return false;
  const letters = value.match(/\p{L}/gu) ?? [];
  const script = value.match(language === "ru" ? /\p{Script=Cyrillic}/gu : /\p{Script=Armenian}/gu) ?? [];
  if (script.length < 15 || script.length / letters.length < 0.8) return false;
  if (language === "hy") return /[՞?？]/u.test(value);
  const text = value.trim().replace(/^(?:На\s+ваш\s+взгляд|По\s+вашему\s+мнению|По\s+вашему\s+опыту)[,:]?\s+/iu, "");
  if (!/[?？]$/.test(text)) return false;
  // Include declined forms and compound prepositions, but never yes/no openings.
  return /^(?:(?:В|Во|С|Со|По|К|Ко|О|Об|Обо|От|Для|Без|Из|Из-за|Из-под|На|За|Перед|Между|При|После|До|Про|Ради|Вместо|Вопреки|Благодаря|Под|Над|Через|У|Кроме|Среди|Насч[её]т|Вокруг|В течение|С помощью|По поводу|В связи с|В пользу|По сравнению с)\s+)?(?:Как|Как(?:ой|ом|ое|ого|ому|ую|им|ими|их|ие|ая|ою)|Почему|Что|Ч[её]м|Чего|Чему|Куда|Откуда|Отчего|Кто|Кого|Кому|Кем|Где|Когда|Насколько|Зачем|Скольк(?:о|их|им|ими)|Чь(?:и|я|ё|е|ю|ей|его|ему|ём|ем|их|им|ими))(?=\s)/iu.test(text);
}

/** Text-only Codex request. The private manual action releases only reviewed results. */
export async function generateMeetingDiscussion(
  topic: string,
  caption: string,
  options: MeetingDiscussionOptions = {},
): Promise<{ ok: true; discussion: MeetingDiscussion; jobId: string } | MeetingDiscussionFailure> {
  const configured = options.queueRoot ?? (process.env.VERNATUN_ANNOUNCE_QUEUE_DIR?.trim() || SUBSCRIPTION_QUEUE_ROOT);
  if (!path.isAbsolute(configured) || !topic.trim() || topic.length > 500 || caption.length > 8000) {
    return { ok: false, error: "Некорректные данные темы для вопросов." };
  }
  const root = path.resolve(configured);
  const id = randomUUID();
  let queued = false, settled = false;
  const fail = (error: string, errorCode: string, stage: DiscussionStage = "unknown"): MeetingDiscussionFailure =>
    ({ ok: false, error, errorCode, stage, ...(queued ? { jobId: id } : {}) });
  try {
    const status = JSON.parse(await fs.readFile(path.join(root, "worker-status.json"), "utf8"));
    if (status.version !== 1 || status.ready !== true || !Number.isFinite(status.updatedAt) ||
        Date.now() - status.updatedAt > 45_000 || status.updatedAt > Date.now() + 5000) {
      return fail("Исполнитель вопросов по подписке сейчас недоступен.", "worker_unavailable");
    }
    const queue = path.join(root, "queue");
    if ((await fs.readdir(queue)).filter(name => name.endsWith(".json")).length >= 10) {
      return fail("Очередь вопросов заполнена.", "queue_full");
    }
    if (options.signal?.aborted) return fail("Подготовка вопросов отменена.", "cancelled");
    const job = { version: 1, id, kind: "meeting-discussion", format: DISCUSSION_FORMAT, createdAt: Date.now(), topic, caption, ...(options.focus ? {focus:options.focus.slice(0,7000)} : {}), ...(options.freshAngles ? { freshAngles: true } : {}), ...(options.privateHostDraft ? { privateHostDraft: true } : {}) };
    const temporary = path.join(queue, `.${id}.tmp`);
    await fs.writeFile(temporary, JSON.stringify(job), { flag: "wx", mode: 0o660 });
    await fs.rename(temporary, path.join(queue, `${id}.json`));
    queued = true;
    await options.onQueued?.(id);
    const deadline = Date.now() + (options.timeoutMs ?? DISCUSSION_WAIT_MS);
    while (Date.now() < deadline) {
      if (options.signal?.aborted) return fail("Подготовка вопросов отменена.", "cancelled");
      let result;
      try {
        const file = path.join(root, "results", `${id}.json`);
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100_000) throw new Error("Invalid discussion result");
        result = JSON.parse(await fs.readFile(file, "utf8"));
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (result) {
        if (result.version !== 1 || result.id !== id) throw new Error("Mismatched discussion result");
        settled = true;
        if (result.ok !== true) {
          const stage: DiscussionStage = typeof result.stage === "string" && /^(?:candidate|review|repair-[12]|review-after-repair-[12])$/.test(result.stage) ? result.stage : "unknown";
          const errorCode = result.error === "discussion_timeout" ? "discussion_timeout" : "discussion_unavailable";
          const failure = fail(errorCode === "discussion_timeout" ? "Подготовка вопросов заняла слишком много времени." : "Исполнитель не смог подготовить вопросы.", errorCode, stage);
          if (result.error === "discussion_unavailable" && stage === "review-after-repair-2" && result.overlap === true) failure.overlap = true;
          if (options.privateHostDraft && stage !== "candidate" && stage !== "unknown") {
            failure.draft = parseDraft(result.privateHostDraft, topic) ?? undefined;
          }
          return failure;
        }
        const discussion = parseMeetingDiscussion(result.discussion, topic);
        if (!discussion) throw new Error("Invalid twenty-question discussion");
        return { ok: true, discussion, jobId: id };
      }
      await new Promise(resolve => setTimeout(resolve, options.pollMs ?? 1500));
    }
    return fail("Не удалось дождаться вопросов от исполнителя по подписке.", "caller_timeout");
  } catch {
    return fail("Не удалось получить корректные 20 вопросов по теме встречи.", "invalid_result");
  } finally {
    if (queued && !settled) await fs.writeFile(path.join(root, "queue", `${id}.cancel`), "cancelled", { mode: 0o660 }).catch(() => {});
  }
}

export function formatMeetingDiscussion(discussion: MeetingDiscussion): string[] {
  const parsed = parseMeetingDiscussion(discussion, discussion.topic);
  if (!parsed || discussion.topic.length > 500) throw new Error("Invalid bilingual discussion");
  return formatDiscussionParts(parsed, "");
}

export function formatPrivateDiscussionDraft(draft: DiscussionDraft, topic: string): string[] {
  const parsed = parseDraft(draft, topic);
  if (!parsed) throw new Error("Invalid private discussion draft");
  return formatDiscussionParts(parsed, "Черновик для ведущего. Возможны похожие ответы или неточности перевода.\n");
}

function formatDiscussionParts(discussion: DiscussionDraft, prefix: string): string[] {
  const parts: string[] = [];
  let current = prefix + `🗣 20 вопросов для трёхчасовой дискуссии (русский / հայերեն)\nТема: ${discussion.topic}`;
  for (const [index, pair] of discussion.questions.entries()) {
    const block = `${index + 1}. ${pair.ru}\n${pair.hy}`;
    if (current.length + 2 + block.length > 4096) { parts.push(current); current = prefix + block; }
    else current += `\n\n${block}`;
  }
  if (current) parts.push(current);
  return parts;
}

/** Exclusive durable claim: duplicate callbacks cannot send the same packet twice. */
export async function startMeetingDiscussionAfterPublish(
  telegram: Telegram,
  adminUserId: number,
  preflightMessageId: number,
  topic: string,
  publication: { ok: boolean; sent?: number; testOnly?: boolean },
  options: DiscussionOptions = {},
): Promise<{ started: true; done: Promise<DiscussionDeliveryResult> } | { started: false; reason: "duplicate" | "invalid" | "publication_failed" }> {
  if (publication?.ok !== true || publication.testOnly || !Number.isSafeInteger(publication.sent) || (publication.sent ?? 0) <= 0) {
    return { started: false, reason: "publication_failed" };
  }
  if (!Number.isSafeInteger(adminUserId) || adminUserId <= 0 || !Number.isSafeInteger(preflightMessageId) || preflightMessageId <= 0 || !topic.trim() || topic.length > 500) {
    return { started: false, reason: "invalid" };
  }
  const directory = path.resolve(options.stateDir ?? path.join(DATA_DIR, "meeting-discussions"));
  await fs.mkdir(directory, { recursive: true, mode: 0o750 });
  const key = createHash("sha256").update(`${adminUserId}:${preflightMessageId}`).digest("hex");
  const file = path.join(directory, `${key}.json`);
  const state: Record<string, unknown> = { version: 1, publicationKey: key, topic, status: "pending", createdAt: Date.now(), deliveredParts: 0 };
  try { await fs.writeFile(file, JSON.stringify(state), { flag: "wx", mode: 0o640 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return { started: false, reason: "duplicate" }; throw error; }
  return deliverQuestions(telegram,adminUserId,topic,file,state,options);
}

// Owner-triggered recovery only for a uniquely matching, recent publication that
// failed during preparation. A prior Telegram attempt is never safe to repeat.
export async function restoreAdminQuestions(
  telegram: Telegram, owner: number, topic: string, requestId: number, options: DiscussionOptions = {},
) {
  if (!Number.isSafeInteger(owner) || owner <= 0 || !Number.isSafeInteger(requestId) ||
      !topic.trim() || topic.length > 500 || /[\r\n]/u.test(topic)) return {started:false as const};
  const dir = path.resolve(options.stateDir ?? path.join(DATA_DIR, "meeting-discussions"));
  const now = Date.now();
  const matches: {file:string; state:Record<string,unknown>}[] = [];
  for (const name of await fs.readdir(dir)) {
    if (!/^[a-f0-9]{64}\.json$/u.test(name)) continue;
    const file = path.join(dir,name);
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 100000 || stat.mtimeMs < now - 86400000) continue;
    const state = JSON.parse(await fs.readFile(file,"utf8"));
    if (state?.version === 1 && state.publicationKey + ".json" === name &&
        state.topic === topic && Number.isSafeInteger(state.createdAt) &&
        state.createdAt <= now && state.createdAt >= now - 86400000) matches.push({file,state});
  }
  if (matches.length !== 1) return {started:false as const};
  const {file,state} = matches[0]!;
  if (state.status !== "failed" || state.deliveredParts !== 0 || state.discussion != null ||
      state.questionJobId != null || !state.errorCode || state.restoreRequest === requestId)
    return {started:false as const};
  // Claim this exact failure generation. A later deliberate retry needs a new
  // failed generation; duplicates and concurrent requests contend for one file.
  const round = typeof state.restoreRound === "number" ? state.restoreRound : 0;
  const claim = file + ".restore-" + round;
  try { await fs.writeFile(claim, String(requestId), {flag:"wx",mode:0o600}); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return {started:false as const};
    throw error;
  }
  state.restoreRequest = requestId;
  state.restoreRound = round + 1;
  state.status = "pending";
  delete state.stage;
  delete state.errorCode;
  return deliverQuestions(telegram,owner,topic,file,state,options);
}

function deliverQuestions(telegram: Telegram, adminUserId: number, topic: string, file: string,
  state: Record<string,unknown>, options: DiscussionOptions) {
  const save = async () => {
    const temporary = `${file}.${randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify({ ...state, updatedAt: Date.now() }), { flag: "wx", mode: 0o640 });
    await fs.rename(temporary, file);
  };
  const done = (async (): Promise<DiscussionDeliveryResult> => {
    const deliveredParts = 0;
    try {
      if (state.restoreRound) await save();
      // Use only the approved topic. Never read a newer meeting or pass along private notes.
      const focus = await options.readFocus?.(topic).catch(()=>"") ?? "";
      const reviewer = options.reviewerId ?? adminUserId;
      const previewDir = options.previewDir ?? (options.stateDir ? path.join(options.stateDir,"previews") : undefined);
      const deadline = Date.now() + (options.timeoutMs ?? DISCUSSION_WAIT_MS);
      let generated = await generateMeetingDiscussion(topic, `Тема: ${topic}`, {...options, focus, privateHostDraft:true, freshAngles: !!state.restoreRound});
      // Only one fresh set, inside the original wait budget and BEFORE any Telegram send.
      if (!generated.ok && generated.overlap && !options.signal?.aborted && deadline > Date.now()) {
        state.firstFailure = "answer_overlap";
        state.attempt = 2;
        await save();
        const remaining = deadline - Date.now();
        if (remaining > 0) generated = await generateMeetingDiscussion(topic, `Тема: ${topic}`, {
          ...options, focus, privateHostDraft:true, freshAngles: true, timeoutMs: remaining,
        });
      }
      if (!generated.ok) {
        state.stage = generated.stage ?? "unknown";
        state.errorCode = generated.overlap ? "answer_overlap" : generated.errorCode ?? "generation_unavailable";
        await previewQuestions(telegram,reviewer,topic,focus,undefined,
          generated.draft ? formatPrivateDiscussionDraft(generated.draft,topic) :
            ["Не удалось проверить все вопросы. В чат ничего не отправлено. Можно уточнить направление для новой попытки."],
          {directory:previewDir});
        state.status="needs_revision";
        await save();
        return {ok:false,deliveredParts:0};
      }
      state.questionJobId=generated.jobId;
      state.status="previewing";
      await save();
      await previewQuestions(telegram,reviewer,topic,focus,generated.discussion,formatMeetingDiscussion(generated.discussion),{directory:previewDir});
      state.status="awaiting_approval";
      await save();
      return { ok: true, deliveredParts };
    } catch {
      state.status = "failed"; state.deliveredParts = deliveredParts;
      await save().catch(() => {});
      await telegram.sendMessage(options.reviewerId ?? adminUserId,
        "Анонс опубликован. Не удалось доставить личное превью. В чат вопросов не отправляла. Новое превью — /meeting_questions "+topic.slice(0,160)).catch(()=>{});
      return { ok: false, deliveredParts };
    }
  })();
  return { started: true as const, done };
}


// Persist only the latest private preview per owner and topic. The callback carries
// a random revision, never a transcript, topic, credential or destination.
type Card = {
  owner:number; topic:string; focus:string; revision:string; created:number;
  status:"preview"|"editing"|"sending"|"sent"|"uncertain"; message:number;
  packet?:MeetingDiscussion; delivered:number;
};
type PreviewOptions = {
  expectedRevision?:string; directory?:string; onPart?:()=>Promise<void>;
};
function cardPath(directory:string|undefined,key:string) {
  return path.join(directory ?? path.join(DATA_DIR,"question-previews"),key+".json");
}
async function saveCard(file:string,card:Card) {
  const tmp=file+"."+randomUUID()+".tmp";
  await fs.writeFile(tmp,JSON.stringify(card),{mode:0o600,flag:"wx"});
  await fs.rename(tmp,file);
}
const activeCards = new Set<string>();
async function exclusive<T>(file:string,fn:()=>Promise<T>) {
  if(activeCards.has(file)) throw Error("preview_busy");
  activeCards.add(file);
  try { return await fn(); } finally { activeCards.delete(file); }
}
export async function previewQuestions(telegram:Telegram,owner:number,topic:string,focus:string,
    packet:MeetingDiscussion|undefined,parts:string[],options:PreviewOptions={}) {
  if(!Number.isSafeInteger(owner)||owner<=0||!parts.length) throw Error("invalid_preview");
  const key=createHash("sha256").update(owner+"|"+topic.trim().toLowerCase()).digest("hex").slice(0,24);
  const file=cardPath(options.directory,key);
  const revision=randomUUID().replaceAll("-","").slice(0,16);
  const data=(action:string)=>"mq:"+action+":"+key+":"+revision;
  const reviewed=packet && parseMeetingDiscussion(packet,topic);
  if(packet && !reviewed) throw Error("invalid_review");
  const rows=[[{text:"🎙 Изменить направление",callback_data:data("edit")}]];
  if(reviewed) rows.push([{text:"✅ Отправить в чат админов",callback_data:data("send")}]);
  rows.push([{text:"Отменить",callback_data:data("cancel")}]);
  return exclusive(file,async()=>{
    await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});
    if(options.expectedRevision && JSON.parse(await fs.readFile(file,"utf8")).revision!==options.expectedRevision) throw Error("stale");
    for (const part of parts) {
      await telegram.sendMessage(owner,part);
      await options.onPart?.();
    }
    const source=focus ? "Ориентир — "+focus.slice(0,460)+(focus.length>460?"…":"") :
      "Примечание к вопросам не получено. Направление можно задать голосом.";
    const message=await telegram.sendMessage(owner,
      "Тема «"+topic+"»\n"+source+"\n\n"+(reviewed ?
      "Список проверен. В чат админов он уйдёт только после твоего одобрения." :
      "Проверка не пройдена. Доступна доработка без отправки в чат."),
      {reply_markup:{inline_keyboard:rows}});
    await saveCard(file,{owner,topic,focus,revision,created:Date.now(),status:"preview",
      message:message.message_id,packet:reviewed??undefined,delivered:0});
    return revision;
  });
}
export const questionControl = /^mq:(edit|send|cancel):([a-f0-9]{24}):([a-f0-9]{16})$/;
type Editing = {file:string;revision:string;expires:number};
const awaitingDirection = new Map<number,Editing>();
export async function controlQuestions(ctx:Context,owner:number|null,directory?:string) {
  const cb=ctx.callbackQuery;
  if(!cb || !("data" in cb))return;
  const match=questionControl.exec(cb.data);
  const notice=(s:string)=>ctx.answerCbQuery(s).catch(()=>{});
  if(!match || !owner || ctx.from?.id!==owner || ctx.from.is_bot || ctx.chat?.type!=="private" || ctx.chat.id!==owner ||
      !cb.message || cb.message.chat.id!==owner) return notice("Только в личном чате создателя.");
  const [,action,key,revision]=match;
  const file=cardPath(directory,key!);
  await exclusive(file,async()=>{
    const card:Card=JSON.parse(await fs.readFile(file,"utf8"));
    if(card.owner!==owner || card.message!==cb.message?.message_id || card.revision!==revision ||
       Date.now()-card.created>48*3600000 || card.status!=="preview") return notice("Эта версия уже недоступна.");
    if(action==="edit"){
      awaitingDirection.set(owner,{file,revision:card.revision,expires:Date.now()+600000});
      await notice("Жду голосовое или текст.");
      await ctx.reply("🎙 Запиши голосовое до 90 секунд или напиши, о чём говорить и чем закончить встречу. Правка действует только на эту подборку. Выход — /cancel.");
      return;
    }
    if(awaitingDirection.get(owner)?.file===file) awaitingDirection.delete(owner);
    if(action==="cancel"){
      await fs.unlink(file);
      await notice("Предпросмотр закрыт.");
      await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
      return;
    }
    const valid=parseMeetingDiscussion(card.packet,card.topic);
    if(!valid) return notice("Отправка недоступна без проверки.");
    const parts=formatMeetingDiscussion(valid);
    card.status="sending";
    await saveCard(file,card); // irreversible claim before the very first Telegram request
    await notice("Отправляю одобренный список.");
    await ctx.editMessageReplyMarkup(undefined).catch(()=>{});
    try {
      for(const part of parts) {
        if(card.delivered) await new Promise(resolve=>setTimeout(resolve,1100));
        await ctx.telegram.sendMessage(QUESTIONS_ADMIN_CHAT_ID,part);
        card.delivered++;
        await saveCard(file,card);
      }
      card.status="sent";
      await saveCard(file,card);
    } catch {
      card.status="uncertain";
      await saveCard(file,card).catch(()=>{});
      await ctx.reply("Доставка не подтверждена. Автоматический повтор отключён во избежание дублей.");
      return;
    }
    await ctx.reply("✅ Все 20 вопросов отправлены в чат администраторов.");
  }).catch(()=>notice("Превью закрыто или уже обрабатывается."));
}

type RevisionOptions = {
  directory?:string; generate?:typeof generateMeetingDiscussion;
  transcribe:(voice:import("../schedule/voice.js").ScheduleVoice)=>Promise<string>;
};
export async function captureQuestionDirection(ctx:Context,owner:number|null,opts:RevisionOptions):Promise<boolean>{
  if(!owner || ctx.from?.id!==owner || ctx.from.is_bot || ctx.chat?.type!=="private" || ctx.chat.id!==owner) return false;
  const pending=awaitingDirection.get(owner);
  const msg=ctx.message;
  if(!pending || !msg || "forward_origin" in msg || !("text" in msg || "voice" in msg)) return false;
  awaitingDirection.delete(owner);
  if("text" in msg && msg.text.trim().startsWith("/")){
    if(msg.text.trim()!=="/cancel")return false;
    await ctx.reply("Ввод правки отменён. Прежний список сохранён.");
    return true;
  }
  if(pending.expires<Date.now()){
    await ctx.reply("Время ввода истекло. Кнопка изменения направления доступна под списком.");
    return true;
  }
  const {file,revision}=pending;
  const card=await exclusive(file,async()=>{
    const saved:Card=JSON.parse(await fs.readFile(file,"utf8"));
    if(saved.owner!==owner || saved.revision!==revision || saved.status!=="preview") throw Error("stale");
    saved.status="editing";
    await saveCard(file,saved);
    return saved;
  }).catch(()=>null);
  if(!card){ await ctx.reply("У этой подборки уже есть новая версия или она закрыта.");return true; }
  const revise=async()=>{
    try{
      const direction=("voice" in msg ? await opts.transcribe(msg.voice) : msg.text).trim();
      if(!direction || direction.length>3000)throw Error("direction");
      await ctx.reply("Уточнение принято. Готовлю новое превью.\n\n"+direction);
      const focus=(direction+"\n\nИсходные ориентиры, если не противоречат уточнению выше:\n"+card.focus).slice(0,7000);
      const result=await (opts.generate??generateMeetingDiscussion)(card.topic,"Тема: "+card.topic,{focus,privateHostDraft:true});
      if(!result.ok && !result.draft) throw Error("no_result");
      const current:Card=JSON.parse(await fs.readFile(file,"utf8"));
      if(current.revision!==revision || current.status!=="editing")return;
      await previewQuestions(ctx.telegram,owner,card.topic,focus,result.ok?result.discussion:undefined,
        result.ok?formatMeetingDiscussion(result.discussion):formatPrivateDiscussionDraft(result.draft!,card.topic),
        {directory:opts.directory,expectedRevision:revision});
      await ctx.telegram.editMessageReplyMarkup(owner,card.message,undefined,undefined).catch(()=>{});
    }catch{
      await exclusive(file,async()=>{
        const current:Card=JSON.parse(await fs.readFile(file,"utf8"));
        if(current.revision===revision && current.status==="editing")await saveCard(file,{...current,status:"preview"});
      }).catch(()=>{});
      await ctx.reply("Не удалось применить правку. В чат ничего не отправлено. Для повторного ввода есть кнопка «Изменить направление» и текстовый режим.").catch(()=>{});
    }
  };
  void revise().catch(()=>{});
  return true;
}
