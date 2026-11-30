import { randomUUID } from "node:crypto";
import { Markup, type Context, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import type { AiEnvKeys } from "../../llm/keys.js";
import { isBroadcasterAdmin } from "../broadcaster/broadcasterAdmin.js";
import { transcribeScheduleVoice } from "../schedule/voice.js";

type Participant = { id: string; displayName: string | null; username: string | null };
type Roster = { uid: string; name: string; username: string | null };
type Entry = { nonce: string; expires: number; eventId: string; title: string; roster: Roster[]; pending?: Roster[] };
const active = new Map<number, Entry>();
const ttl = 10 * 60_000;
const spoken = ["ноль", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять", "десять", "одиннадцать", "двенадцать", "тринадцать", "четырнадцать", "пятнадцать", "шестнадцать", "семнадцать", "восемнадцать", "девятнадцать", "двадцать"];
const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").trim();
const person = (u: Participant): Roster => ({ uid: u.id, name: u.displayName || u.username || "Участник", username: u.username });
const label = (p: Roster) => p.name + (p.username ? " @" + p.username : "");

/** Parse the complete utterance. An unmatched or ambiguous item rejects the whole preview. */
export async function matchAttendance(input: string, roster: Roster[], findHandle: (handle: string) => Promise<Roster[]>) {
  const names = norm(input).replace(/[.!?]+$/u, "").replace(/^(?:пришли участники|пришли|пришел|отметь)\s+/u, "")
    .split(/[,;\n]+|\s+и\s+/u).map(s => s.trim()).filter(Boolean);
  if (!names.length || names.length > 40) throw Error("list");
  const selected = new Map<string, Roster>();
  for (const item of names) {
    const key = item.replace(/^(?:номер|номера)\s+/u, "");
    const number = /^\d{1,3}$/.test(key) ? Number(key) : spoken.indexOf(key);
    const handle = /^@([a-z0-9_]{3,32})$/i.exec(key)?.[1];
    const candidates = number >= 0 ? roster.slice(Math.max(0, number - 1), number)
      : handle ? await findHandle(handle)
      : roster.filter(p => norm(p.name) === key || norm(p.username || "") === key);
    if (candidates.length !== 1) throw Error("unmatched");
    selected.set(candidates[0].uid, candidates[0]);
  }
  return [...selected.values()];
}

export function registerGrowthAttendance(bot: Telegraf, db: PrismaClient, env: EnvShape, keys: AiEnvKeys) {
  const allowed = async (ctx: Context) => ctx.chat?.type === "private" && !!ctx.from && await isBroadcasterAdmin(db, env, ctx.from.id);
  const selectMeeting = async (ctx: Context, sourceId: string) => {
    const event = await db.event.findFirst({
      where: { sourceId, status: { in: ["published", "completed"] }, startAt: { lte: new Date() } },
      include: { bookings: { where: { status: "confirmed" }, include: { user: true }, orderBy: { id: "asc" } } },
    });
    if (!event) return ctx.reply("Прошедшая встреча не найдена.");
    const roster = event.bookings.map(b => person(b.user));
    const title = event.title + " · " + event.startAt.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
    active.set(ctx.from!.id, { nonce: randomUUID(), expires: Date.now() + ttl, eventId: event.id, title, roster });
    await ctx.reply(title + "\nПришлите текст или голосовое с номерами из списка через запятую или союз «и». Например, «один и три». Можно назвать полное имя из списка или написать точный @username знакомого боту гостя без записи. Я покажу выбранных людей до сохранения. Отмена: /attendance_cancel.");
    const lines = roster.map((p, i) => (i + 1) + ". " + label(p));
    for (let i = 0; i < lines.length; i += 12) await ctx.reply(lines.slice(i, i + 12).join("\n"));
  };
  bot.command("attendance", async ctx => {
    if (!await allowed(ctx)) return;
    active.delete(ctx.from.id);
    const sourceId = ctx.message.text.trim().split(/\s+/)[1];
    if (sourceId) { await selectMeeting(ctx, sourceId); return; }
    const events = await db.event.findMany({ where: { sourceId: { not: null }, status: { in: ["published", "completed"] }, startAt: { lte: new Date() } }, orderBy: { startAt: "desc" }, take: 8 });
    if (!events.length) { await ctx.reply("В календаре пока нет прошедших встреч."); return; }
    await ctx.reply("Выберите встречу для отметки присутствия.", Markup.inlineKeyboard(events.map(e => [
      Markup.button.callback(e.startAt.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" }) + " · " + e.title.slice(0, 40), "growth_pick:" + e.id),
    ])));
  });
  bot.action(/^growth_pick:([a-zA-Z0-9_-]+)$/, async ctx => {
    await ctx.answerCbQuery();
    if (!await allowed(ctx)) return;
    const e = await db.event.findUnique({ where: { id: ctx.match[1] }, select: { sourceId: true } });
    if (e?.sourceId) await selectMeeting(ctx, e.sourceId);
  });
  bot.command("attendance_cancel", async ctx => {
    if (!await allowed(ctx)) return;
    active.delete(ctx.from.id); await ctx.reply("Отметка посещений отменена.");
  });
  bot.action(/^growth_confirm:([0-9a-f-]{36})$/, async ctx => {
    await ctx.answerCbQuery();
    if (!await allowed(ctx)) return;
    const entry = active.get(ctx.from.id);
    if (!entry?.pending || entry.expires <= Date.now() || entry.nonce !== ctx.match[1]) {
      await ctx.reply("Превью устарело. Начните с /attendance."); return;
    }
    const selected = entry.pending;
    active.delete(ctx.from.id);
    try {
      await db.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM events WHERE id = ${entry.eventId} FOR UPDATE`;
        const event = await tx.event.findFirst({ where: { id: entry.eventId, sourceId: { not: null }, status: { in: ["published", "completed"] }, startAt: { lte: new Date() } } });
        if (!event) throw Error("Meeting no longer available");
        for (const p of selected) {
          const where = { userId: p.uid, eventId: event.id };
          const count = await tx.booking.updateMany({ where: { ...where, status: "confirmed", attendedAt: null }, data: { attendedAt: new Date() } });
          if (count.count) continue; // The trigger has already queued this booking's attendance.
          const existing = await tx.booking.findUnique({ where: { userId_eventId: where } });
          if (existing?.attendedAt) continue;
          // A walk-in adds an attendance fact without creating a registration.
          const user = await tx.user.findUniqueOrThrow({ where: { id: p.uid }, select: { growthContentId: true } });
          await tx.growthEvent.createMany({ data: [{
            id: "a:" + p.uid + ":" + event.id, userId: p.uid, kind: "attendance",
            occurredAt: event.startAt, contentId: user.growthContentId,
          }], skipDuplicates: true });
        }
      });
    } catch {
      if (!active.has(ctx.from.id) && entry.expires > Date.now()) active.set(ctx.from.id, entry);
      await ctx.reply("Сохранить посещения не удалось. Повторите подтверждение или начните с /attendance.");
      return;
    }

    await ctx.reply("Сохранены посещения: " + selected.map(label).join(", ") + ".");
  });
  bot.use(async (ctx, next) => {
    const uid = ctx.from?.id;
    const entry = uid && active.get(uid);
    if (!uid || !entry || ctx.chat?.type !== "private" || !ctx.message) return next();
    if (entry.expires <= Date.now()) { active.delete(uid); return next(); }
    const msg = ctx.message;
    if ("text" in msg && msg.text.startsWith("/")) { active.delete(uid); return next(); }
    if (!await allowed(ctx)) { active.delete(uid); return; }
    entry.pending = undefined;
    const nonce = randomUUID(); entry.nonce = nonce;
    const current = () => active.get(uid)?.nonce === nonce && entry.expires > Date.now();
    try {
      const input = "text" in msg ? msg.text : "voice" in msg
        ? await transcribeScheduleVoice(bot.telegram, msg.voice, keys, env.telegramProxyUrl) : "";
      const selected = await matchAttendance(input, entry.roster, async username =>
        (await db.user.findMany({ where: { username: { equals: username, mode: "insensitive" } }, take: 2 })).map(person));
      if (!current()) return;
      entry.pending = selected;
      await ctx.reply(entry.title + "\nОтметить присутствие?\n" + selected.map(label).join("\n"),
        Markup.inlineKeyboard([Markup.button.callback("Подтвердить", "growth_confirm:" + nonce)]));
    } catch {
      if (current()) await ctx.reply("Не удалось однозначно прочитать весь список. Сверьте номера и пришлите их текстом через запятую. Например, 1, 3. Ничего не сохранено.");
    }
  });
}
