import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { Context, Telegraf } from "telegraf";
import type { EnvShape } from "../../env.js";
import { resolveBotCreatorTelegramUserId } from "../../admin/cartelAuth.js";
import { CB_MEETING_QUESTIONS } from "../../help/familyMenu.js";
import { DATA_DIR } from "../shared/paths.js";
import { readTopicContext } from "./topicPlanner.js";
import { evaluateSheetAnnouncementTime, selectFutureSheetAnnouncement, DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL, fetchAnnouncementFromSheet, type FetchAnnouncementSheetResult } from "./fetchAnnouncementSheet.js";
import { formatMeetingDiscussion, formatPrivateDiscussionDraft, generateMeetingDiscussion, restoreAdminQuestions, previewQuestions, controlQuestions, questionControl } from "./meetingDiscussion.js";
import type { SubscriptionPhotoOptions } from "./subscriptionPhoto.js";

export type ManualMeetingQuestionsOptions = {
  fetchMeeting?: () => Promise<FetchAnnouncementSheetResult>;
  generate?: typeof generateMeetingDiscussion;
  queueOptions?: SubscriptionPhotoOptions;
  stateDir?: string;
  publicationStateDir?: string;
  readFocus?:FocusReader;
};

/** Owner-only explicit action; model/Sheet work never blocks the update handler. */
export function registerMeetingQuestions(bot: Telegraf, env: EnvShape, options: ManualMeetingQuestionsOptions = {}) {
  const running = new Map<number, Promise<void>>();
  const seen = new Set<string>();
  const directory = path.resolve(options.stateDir ?? path.join(DATA_DIR, "manual-meeting-questions"));
  const fetchMeeting = options.fetchMeeting ?? (() => fetchClubMeeting(env.announceSheetWebAppUrl || DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL));
  const generate = options.generate ?? generateMeetingDiscussion;
  const readFocus=options.readFocus ?? (options.stateDir ? async()=>"" : readQuestionFocus);
  const previewDir=options.stateDir ? path.join(options.stateDir,"previews") : undefined;
  bot.action(questionControl, async ctx=>{ await controlQuestions(ctx,resolveBotCreatorTelegramUserId(env),previewDir); });

  const start = async (ctx: Context) => {
    const uid = ctx.from?.id;
    const creatorId = resolveBotCreatorTelegramUserId(env);
    if (!creatorId || uid !== creatorId || ctx.from?.is_bot || ctx.chat?.type !== "private" || ctx.chat.id !== creatorId) {
      if (ctx.callbackQuery) await ctx.answerCbQuery("Только создателю в личке с ботом").catch(() => {});
      return;
    }
    if (!Number.isSafeInteger(ctx.update.update_id) ||
        (ctx.callbackQuery && (typeof ctx.callbackQuery.id !== "string" || !ctx.callbackQuery.id))) return;
    const explicit = !ctx.callbackQuery && ctx.message && "text" in ctx.message
      ? ctx.message.text.replace(/^\/meeting_questions(?:@\w+)?(?:\s+|$)/i, "").trim() : "";
    if (explicit && (explicit.length > 160 || /[\r\n]/.test(explicit))) {
      await ctx.reply("Укажи тему одной строкой до 160 символов.");
      return;
    }
    const identity = ctx.callbackQuery ? `callback:${ctx.callbackQuery.id}` : `update:${ctx.update.update_id}`;
    if (seen.has(identity)) {
      if (ctx.callbackQuery) await ctx.answerCbQuery().catch(() => {});
      return;
    }
    seen.add(identity);
    if (seen.size > 1024) seen.delete(seen.values().next().value!);
    if (running.has(uid)) {
      if (ctx.callbackQuery) await ctx.answerCbQuery("Вопросы уже готовятся").catch(() => {});
      else await bot.telegram.sendMessage(uid, "Вопросы уже готовятся. Дождитесь результата перед новым запросом.").catch(() => {});
      return;
    }

    // Claim before model work and keep it across restarts. A later deliberate
    // click has a new callback ID, so the same topic can be requested again.
    const key = createHash("sha256").update(`${uid}:${identity}`).digest("hex");
    const file = path.join(directory, `${key}.json`);
    const state: Record<string, unknown> = { version: 1, status: "claimed", createdAt: Date.now(), deliveredParts: 0 };
    const save = async () => {
      const temporary = `${file}.${randomUUID()}.tmp`;
      await fs.writeFile(temporary, JSON.stringify({ ...state, updatedAt: Date.now() }), { flag: "wx", mode: 0o640 });
      await fs.rename(temporary, file);
    };
    const task = (async () => {
      let claimed = false;
      let phase: "sheet" | "generation" | "delivery" = "delivery";
      try {
        await fs.mkdir(directory, { recursive: true, mode: 0o750 });
        try { await fs.writeFile(file, JSON.stringify(state), { flag: "wx", mode: 0o640 }); claimed = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") return; throw error; }
        let topic = explicit;
        let date="",time="";
        if (!topic) {
          await bot.telegram.sendMessage(uid, "📖 Читаю активную тему из Google Таблицы для вопросов…");
          phase = "sheet";
          const fetched = await fetchMeeting();
          if (!fetched.ok || !fetched.event.topic.trim()) throw new Error("sheet_unavailable");
          topic = fetched.event.topic.trim();
          date=fetched.event.date; time=fetched.event.time;
        }
        state.topic = topic; state.status = "generating";
        await save();
        phase = "delivery";
        await bot.telegram.sendMessage(uid, `🗣 ${explicit ? "Тема" : "Тема из таблицы"}: ${topic}\nГотовлю 20 коротких вопросов с армянским переводом и проверяю, чтобы вероятные ответы не повторялись. Это может занять несколько минут.`);
        // Only the dedicated editorial field. No public footer, payment data or destinations.
        const focus=await readFocus(topic,date,time).catch(()=>"");
        phase = "generation";
        const result = await generate(topic, `Тема: ${topic}`, { ...options.queueOptions, focus, privateHostDraft: true, onQueued: async jobId => {
          state.jobId = jobId; state.stage = "unknown";
          await save();
        } });
        if (!result.ok) {
          if (/^[0-9a-f-]{36}$/i.test(result.jobId ?? "")) state.jobId = result.jobId;
          state.stage = /^(?:candidate|review|repair-[12]|review-after-repair-[12])$/.test(result.stage ?? "") ? result.stage : "unknown";
          state.errorCode = ["discussion_timeout", "discussion_unavailable", "worker_unavailable", "queue_full", "cancelled", "caller_timeout", "invalid_result"].includes(result.errorCode ?? "") ? result.errorCode : "generation_unavailable";
          if (!result.draft) throw new Error("reviewed_questions_unavailable");
        }
        if (result.ok && result.discussion.topic !== topic) throw new Error("reviewed_questions_unavailable");
        const parts = result.ok ? formatMeetingDiscussion(result.discussion) : formatPrivateDiscussionDraft(result.draft!, topic);
        state.discussion = result.ok ? result.discussion : result.draft; state.reviewPassed = result.ok; state.jobId = result.jobId; state.status = "sending";
        await save();
        phase = "delivery";
        await previewQuestions(bot.telegram,uid,topic,focus,result.ok?result.discussion:undefined,parts,{
          directory:previewDir,onPart:async()=>{state.deliveredParts=Number(state.deliveredParts)+1;await save();},
        });
        state.status = "sent";
        await save();
      } catch {
        if (claimed) {
          state.status = "failed_no_retry";
          state.failurePhase = phase;
          state.errorCode ??= phase === "sheet" ? "sheet_unavailable" : phase === "delivery" ? "delivery_failed" : "generation_unavailable";
          await save().catch(() => {});
        }
        const message = phase === "sheet"
          ? "⚠️ Не удалось прочитать будущую встречу. Пришли тему напрямую, например /meeting_questions Итоги года"
          : phase === "generation"
            ? (state.errorCode === "worker_unavailable" || state.errorCode === "queue_full"
              ? "Генератор сейчас занят или недоступен."
              : state.stage === "candidate" ? "Не удалось собрать 20 корректных пар вопросов на русском и армянском."
              : "Не удалось завершить проверку вопросов и перевода.") +
              " Повторить без публикации анонса — /meeting_questions " + String(state.topic ?? "").slice(0, 160)
            : Number(state.deliveredParts) > 0
              ? "⚠️ Не все вопросы удалось доставить. Список сохранён; автоматически повторно не отправляю."
              : "⚠️ Не удалось отправить сообщение в личку. Попробуйте ещё раз позже.";
        await bot.telegram.sendMessage(uid, message).catch(() => {});
      }
    })();
    running.set(uid, task);
    void task.finally(() => { if (running.get(uid) === task) running.delete(uid); }).catch(() => {});
    if (ctx.callbackQuery) await ctx.answerCbQuery("Формирую вопросы…").catch(() => {});
  };

  bot.action(CB_MEETING_QUESTIONS, start);
  bot.command("meeting_questions", start);
  bot.command("restore_questions", async ctx => {
    const owner = resolveBotCreatorTelegramUserId(env);
    if (!owner || ctx.from?.id !== owner || ctx.from.is_bot || ctx.chat?.type !== "private" ||
        ctx.chat.id !== owner || !ctx.message || !("text" in ctx.message) || "forward_origin" in ctx.message) return;
    const topic = ctx.message.text.replace(/^\/restore_questions(?:@\w+)?(?:\s+|$)/i,"").trim();
    if (!topic) {
      await ctx.reply("Формат команды восстановления превью — /restore_questions и точная тема опубликованной встречи.");
      return;
    }
    const recovery = await restoreAdminQuestions(bot.telegram,owner,topic,ctx.update.update_id,{
      ...options.queueOptions, stateDir: options.publicationStateDir, readFocus, previewDir,
    }).catch(()=>null);
    if (!recovery?.started) {
      await ctx.reply("Восстановление не запущено. Нужна одна публикация за последние сутки с этой темой и сбоем до начала отправки вопросов.");
      return;
    }
    void recovery.done.then(async result => {
      if (result.ok) await bot.telegram.sendMessage(owner,"Превью готово. Список остаётся в личке до одобрения.");
    }).catch(()=>{});
    await ctx.reply("Готовлю личное превью для одобрения. Анонс повторно не публикую.");
  });

  return { waitForIdle: async () => { while (running.size) await Promise.allSettled([...running.values()]); } };
}

// A manually entered status can block the spill formula, breaking both the
// selected-event endpoint and signed header validation. Read only A:E of the
// same club tab, never trust the stale flag and never alter the spreadsheet.
function csvRows(csv:string) {
  if (!csv || csv.length > 2_000_000) throw Error("invalid agenda size");
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  csv = csv.replace(/^\uFEFF/, "");
  for (let i=0; i<csv.length; i++) {
    const c=csv[i];
    if (c === '"') {
      if (quoted && csv[i+1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && c === ",") { row.push(cell); cell = ""; }
    else if (!quoted && (c === "\n" || c === "\r")) {
      if (c === "\r" && csv[i+1] === "\n") i++;
      rows.push([...row, cell]); row=[]; cell="";
    } else cell+=c;
  }
  if (quoted) throw Error("truncated agenda");
  if (cell || row.length) rows.push([...row,cell]);
  return rows;
}

export function parseMeetingRows(csv: string) {
  const rows=csvRows(csv);
  if (rows.shift()?.slice(0,5).join("|") !== "Дата|Время|Место|Тема|Примечание" ||
      !rows.length || rows.length>1998) throw Error("agenda schema");
  return rows.flatMap((cells, i) => {
    if (!cells.some(x=>x.trim())) return [];
    if (cells.length !== 5) throw Error("invalid agenda row");
    const [date,time,place,topic,note]=cells;
    if (!topic.trim()) return [];
    const event={rowNumber:i+3,date:date.trim(),time:time.trim().replace(/^(\d{1,2})-(\d\d)$/, "$1:$2"),place:place.trim(),topic:topic.trim(),note};
    if (event.topic.length>1000 || note.length>8000 || event.place.length>1000 ||
        evaluateSheetAnnouncementTime(event,new Date())==="unknown") throw Error("invalid agenda fields");
    return [event];
  });
}

export async function readMeetingRows() {
  try { return await readTopicContext(); } catch {
    const root = "https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/";
    for (const suffix of ["export?format=csv&gid=0&range=A2:E1999","gviz/tq?tqx=out:csv&gid=0&range=A2:E1999&headers=1"]) {
      try {
        const response = await fetch(root+suffix,{headers:{"Cache-Control":"no-cache"},signal:AbortSignal.timeout(12000)});
        if (!response.ok) continue;
        const rows = parseMeetingRows(await response.text());
        if (rows.length) return rows;
      } catch { /* Try only the same spreadsheet, without logging its contents. */ }
    }
    throw Error("agenda unavailable");
  }
}

// A network failure says nothing about whether the meeting has started.
// Only the canonical agenda has an alternate source. Never override access denial.
export async function fetchClubMeeting(url: string, attempts = 2,
    reader: typeof fetchAnnouncementFromSheet = fetchAnnouncementFromSheet,
    rows: typeof readMeetingRows = readMeetingRows): Promise<FetchAnnouncementSheetResult> {
  const result = await reader(url, { maxAttempts: attempts, readContext: rows });
  if (result.ok || result.reason !== "network_error" || url !== DEFAULT_ANNOUNCE_SHEET_WEB_APP_URL) return result;
  try { return selectFutureSheetAnnouncement(await rows(),new Date()); }
  catch { return result; }
}

type FocusReader = (topic:string, date?:string, time?:string) => Promise<string>;
const normalizedTopic = (s:string) => s.normalize("NFC").trim().replace(/\s+/gu," ").toLowerCase();
function slot(date:string, time:string) {
  const local = /^(\d{1,2})[.](\d{1,2})[.](?:20)?(\d\d)$/.exec(date.trim());
  const iso = /^20(\d\d)-(\d\d)-(\d\d)$/.exec(date.trim());
  const hm = /^(\d{1,2})[:-](\d\d)(?::00)?$/.exec(time.trim());
  if (!hm || (!local && !iso)) return "";
  return [local?.[3] ?? iso![1], local?.[2] ?? iso![2], local?.[1] ?? iso![3],hm[1],hm[2]].map(Number).join("-");
}

// Column E is the public footer. Only column G may become a private discussion brief.
export function selectQuestionFocus(csv:string,topic:string,date="",time=""):string {
  const rows = csvRows(csv);
  const header = rows.shift();
  if (header?.[0]!=="Дата" || header[1]!=="Время" || header[3]!=="Тема" || header[6]!=="Примечание к вопросам") throw Error("focus_schema");
  const stamp = slot(date,time);
  const found = rows.filter(row=>normalizedTopic(row[3]??"")===normalizedTopic(topic) &&
    (!(date || time) || (!!stamp && slot(row[0]??"",row[1]??"")===stamp)));
  if (found.length!==1) return "";
  const note = found[0]![6]?.trim() ?? "";
  if (note.length>4000) throw Error("focus_length");
  return note;
}

export async function readQuestionFocus(topic:string,date?:string,time?:string) {
  const root="https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/";
  for(const query of ["export?format=csv&gid=0&range=A2:G1999","gviz/tq?tqx=out:csv&gid=0&range=A2:G1999&headers=1"]){
    try {
      const response=await fetch(root+query,{headers:{"Cache-Control":"no-cache"},signal:AbortSignal.timeout(12000)});
      if(response.ok) return selectQuestionFocus(await response.text(),topic,date,time);
    } catch { /* Do not log sheet contents. */ }
  }
  throw Error("focus_unavailable");
}

