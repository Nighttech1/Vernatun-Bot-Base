import { randomUUID } from "node:crypto";
import { Markup, type Context, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import type { AiEnvKeys } from "../../llm/keys.js";
import { requirePrivateCartelMember } from "../../admin/cartelAuth.js";
import { readSchedule, prepareScheduleApply, applyScheduleChange, type ScheduleEnvelope } from "./client.js";
import { planScheduleChange } from "./planner.js";
import { transcribeScheduleVoice, type ScheduleVoice } from "./voice.js";
import { formatScheduleDiff, type ScheduleSnapshot, type ScheduleOperation } from "./types.js";

import { registerMeetingFormatPhotos } from "../calendar/registerMeetingFormatPhotos.js";

type Draft = { id: string; expiresAt: number; snapshot: ScheduleSnapshot; operations: ScheduleOperation[]; envelope: ScheduleEnvelope };
type Clarification = { original: string; receivedAt: number; turns: Array<{ question: string; answer: string }>; pendingQuestion: string };
export type ScheduleDependencies = {
  read: typeof readSchedule; plan: typeof planScheduleChange; prepare: typeof prepareScheduleApply; apply: typeof applyScheduleChange;
  transcribe: typeof transcribeScheduleVoice; now: () => number;
};
const defaults: ScheduleDependencies = { read: readSchedule, plan: planScheduleChange, prepare: prepareScheduleApply, apply: applyScheduleChange, transcribe: transcribeScheduleVoice, now: Date.now };
const awaiting = new Map<number, number>();
export function isAwaitingScheduleInput(uid: number): boolean { const end = awaiting.get(uid); if (end && end > Date.now()) return true; awaiting.delete(uid); return false; }

export function createScheduleFlow(bot: Telegraf, env: EnvShape, keys: AiEnvKeys, deps: ScheduleDependencies = defaults) {
  const drafts = new Map<number, Draft>(), busy = new Set<number>(), seenUpdates = new Set<number>(), sessions = new Map<number, string>();
  const clarification = new Map<number, Clarification>();
  const validAwaiting = (uid: number) => { const end = awaiting.get(uid); if (end && end > deps.now()) return true; awaiting.delete(uid); return false; };
  async function start(uid: number): Promise<void> {
    if (busy.has(uid)) { await bot.telegram.sendMessage(uid, "Изменение расписания ещё обрабатывается. Дождитесь результата."); return; }
    const session = randomUUID(); sessions.set(uid, session);
    drafts.delete(uid); clarification.delete(uid); awaiting.set(uid, deps.now() + 15 * 60000); busy.add(uid);
    try {
      const snapshot = await deps.read();
      if (sessions.get(uid) !== session || !validAwaiting(uid)) return;
      const list = snapshot.events.slice(0, 25).map(event => `${event.date || "дата не задана"} ${event.startTime || ""} — ${event.title || event.kind || "без названия"} [${event.status || "без статуса"}], ID ${event.id}`).join("\n");
      await bot.telegram.sendMessage(uid, `📅 Расписание\nЧасовой пояс: Москва.\n\n${list || "Пока нет событий."}\n\nНапишите изменение или пришлите голосовое до 90 секунд. Например: «Добавь разговорную встречу 28 ноября в 15:00 с названием …». Сначала покажу точные изменения, затем попрошу подтвердить. Отмена: /schedule_cancel.`.slice(0, 4000));
    } catch (error) { awaiting.delete(uid); await bot.telegram.sendMessage(uid, error instanceof Error ? error.message : "Расписание пока не подключено."); }
    finally { busy.delete(uid); }
  }
  async function input(uid: number, updateId: number, input: string | ScheduleVoice, receivedAt: number): Promise<boolean> {
    if (!validAwaiting(uid)) return false;
    if (busy.has(uid) || seenUpdates.has(updateId)) return true;
    busy.add(uid); drafts.delete(uid); seenUpdates.add(updateId);
    const session = sessions.get(uid);
    const cancelled = () => sessions.get(uid) !== session || !validAwaiting(uid);
    if (seenUpdates.size > 500) seenUpdates.delete(seenUpdates.values().next().value!);
    try {
      const instruction = typeof input === "string" ? input : await deps.transcribe(bot.telegram, input, keys, env.telegramProxyUrl);
      if (cancelled()) return true;
      if (typeof input !== "string") await bot.telegram.sendMessage(uid, `🎙 Распознано: ${instruction}\n\nПроверьте расшифровку: запись возможна только после одобрения точного превью.`);
      const snapshot = await deps.read();
      if (cancelled()) return true;
      const previous = clarification.get(uid);
      if (previous && previous.turns.length >= 3) { clarification.delete(uid); await bot.telegram.sendMessage(uid, "Не удалось уточнить запрос за три ответа. Напишите его заново целиком: событие, дата, время и нужное изменение."); return true; }
      const turns = previous ? [...previous.turns, { question: previous.pendingQuestion, answer: instruction }] : [];
      const planningInstruction = previous ? `Первоначальный запрос администратора:\n${previous.original}\n\n${turns.map((turn, index) => `Уточнение ${index + 1}: ${turn.question}\nОтвет администратора: ${turn.answer}`).join("\n\n")}` : instruction;
      if (planningInstruction.length > 3000) { clarification.delete(uid); await bot.telegram.sendMessage(uid, "Уточнения стали слишком длинными. Напишите итоговый запрос заново одним сообщением до 3000 символов; таблица не менялась."); return true; }
      const originalReceivedAt = previous?.receivedAt ?? receivedAt;
      const proposal = await deps.plan(keys, planningInstruction, snapshot, originalReceivedAt);
      if (cancelled()) return true;
      if (!proposal.ok) {
        if (turns.length >= 3) { clarification.delete(uid); await bot.telegram.sendMessage(uid, `${proposal.clarification}\n\nЛимит уточнений достигнут. Напишите новый полный запрос; таблица не менялась.`); return true; }
        clarification.set(uid, { original: previous?.original ?? instruction, receivedAt: originalReceivedAt, turns, pendingQuestion: proposal.clarification });
        await bot.telegram.sendMessage(uid, `${proposal.clarification}\n\nПришлите уточнение; исходный запрос сохранён, таблица не менялась.`); return true;
      }
      clarification.delete(uid);
      const prepared = deps.prepare(snapshot, proposal.operations);
      const id = randomUUID();
      const diff = `Москва, Europe/Moscow\n\n${formatScheduleDiff(snapshot, proposal.operations)}\n\nПрименить именно эти изменения? Превью действует 5 минут.`;
      if (diff.length > 3900) { await bot.telegram.sendMessage(uid, "Изменений слишком много для одного понятного превью. Разделите запрос на несколько сообщений; таблица не менялась."); return true; }
      drafts.set(uid, { id, expiresAt: deps.now() + 5 * 60000, snapshot, operations: proposal.operations, envelope: prepared.envelope });
      await bot.telegram.sendMessage(uid, diff, Markup.inlineKeyboard([[Markup.button.callback("✅ Применить", `schedule_ok:${id}`)], [Markup.button.callback("❌ Отменить", `schedule_cancel:${id}`)]]));
      return true;
    } catch (error) { await bot.telegram.sendMessage(uid, error instanceof Error ? error.message : "Не удалось подготовить изменение. Таблица не менялась."); return true; }
    finally { busy.delete(uid); }
  }
  async function approve(uid: number, id: string): Promise<boolean> {
    const draft = drafts.get(uid);
    if (!draft || draft.id !== id || draft.expiresAt <= deps.now() || busy.has(uid)) return false;
    drafts.delete(uid); clarification.delete(uid); awaiting.delete(uid); busy.add(uid);
    try {
      await deps.apply(draft.snapshot, draft.operations, draft.envelope);
      await bot.telegram.sendMessage(uid, "✅ Изменения записаны в расписание и проверены. Сайт обновит опубликованные события автоматически, обычно за 1–2 минуты.");
    } catch (error) { await bot.telegram.sendMessage(uid, `${error instanceof Error ? error.message : "Не удалось подтвердить запись."}\nНе отправляю повторную запись автоматически. Откройте «Расписание» и проверьте результат.`); }
    finally { busy.delete(uid); }
    return true;
  }
  function cancel(uid: number, id?: string): boolean {
    const draft = drafts.get(uid); if (id && draft?.id !== id) return false;
    drafts.delete(uid); clarification.delete(uid); awaiting.delete(uid); sessions.delete(uid); return true;
  }
  return { start, input, approve, cancel, isAwaiting: validAwaiting };
}

/** Register before older admin captures; it consumes only its own private Cartel input session. */
export function registerSchedule(bot: Telegraf, prisma: PrismaClient, env: EnvShape, keys: AiEnvKeys, deps: ScheduleDependencies = defaults): void {
  registerMeetingFormatPhotos(bot, prisma, env);
  const flow = createScheduleFlow(bot, env, keys, deps);
  const allowed = async (ctx: Context) => ctx.chat?.type === "private" && ctx.from?.id && await requirePrivateCartelMember(ctx, prisma, env) ? ctx.from.id : null;
  bot.action("schedule_start", async ctx => { const uid = await allowed(ctx); await ctx.answerCbQuery().catch(() => {}); if (uid) await flow.start(uid); });
  bot.action(/^schedule_(ok|cancel):([0-9a-f-]{36})$/, async ctx => {
    const uid = await allowed(ctx); await ctx.answerCbQuery().catch(() => {}); if (!uid) return;
    const [, action, id] = ctx.match;
    const accepted = action === "ok" ? await flow.approve(uid, id!) : flow.cancel(uid, id);
    if (!accepted) await ctx.reply("Превью устарело или принадлежит другому администратору. Откройте «Расписание» заново.");
    else if (action === "cancel") await ctx.reply("Изменения отменены. Таблица не менялась.");
  });
  bot.use(async (ctx, next) => {
    if (ctx.chat?.type !== "private") return next();
    const message = ctx.message;
    const text = message && "text" in message ? message.text : null;
    const start = text !== null && (/^\/schedule(?:@\w+)?\s*$/i.test(text.trim()) || text.trim() === "Расписание");
    const cancel = text !== null && /^\/schedule_cancel(?:@\w+)?\s*$/i.test(text.trim());
    const uid = ctx.from?.id;
    if (!start && !cancel && (!uid || !flow.isAwaiting(uid))) return next();
    if (text?.trim().startsWith("/") && !start && !cancel) { if (uid) flow.cancel(uid); return next(); }
    const authorized = await allowed(ctx); if (!authorized) return;
    if (start) return flow.start(authorized);
    if (cancel) { flow.cancel(authorized); await ctx.reply("Редактирование расписания отменено."); return; }
    if (message && "voice" in message) await flow.input(authorized, ctx.update.update_id, message.voice, message.date * 1000);
    else if (text !== null) await flow.input(authorized, ctx.update.update_id, text, message!.date * 1000);
    else await ctx.reply("Для расписания пришлите текст или голосовое сообщение.");
  });
}
