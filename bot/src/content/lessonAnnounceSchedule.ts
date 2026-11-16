import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateCartelMember, isCartelMember, parseCartelIdsFromJson } from "../admin/cartelAuth.js";
import { sendLessonAnnouncePreflightToUser } from "./lessonAnnouncePreflightSend.js";
import { runLessonAnnouncePublishSlotsTick } from "./lessonAnnouncePublishSlots.js";
import { getWallClockInTimeZone, LESSON_ANNOUNCE_WALL_TZ } from "./lessonAnnounceWallClock.js";
import { resolveLessonScheduleReminderRecipients } from "./lessonAnnounceScheduleRecipients.js";

const TICK_MS = 60 * 1000;

function extractAfterCommand(text: string): string {
  const m = text.trim().match(/^\/lesson_announce_schedule(?:@\w+)?\s*([\s\S]*)$/i);
  return (m?.[1] ?? "").trim();
}

/** 0 = вс … 6 = сб (как в JS getDay). Только точное совпадение токена (границы \\b для кириллицы в JS ненадёжны). */
function tokenToDow(raw: string): number | null {
  const c = raw.toLowerCase().replace(/\.$/, "").trim();
  if (/^[0-6]$/.test(c)) return Number(c);
  const table: Record<string, number> = {
    вс: 0,
    воскресенье: 0,
    sun: 0,
    sunday: 0,
    пн: 1,
    понедельник: 1,
    mon: 1,
    monday: 1,
    вт: 2,
    вторник: 2,
    tue: 2,
    tues: 2,
    tuesday: 2,
    ср: 3,
    среда: 3,
    wed: 3,
    wednesday: 3,
    чт: 4,
    четверг: 4,
    thu: 4,
    thur: 4,
    thurs: 4,
    thursday: 4,
    пт: 5,
    пятница: 5,
    fri: 5,
    friday: 5,
    сб: 6,
    суббота: 6,
    sat: 6,
    saturday: 6,
  };
  const dow = table[c];
  return dow === undefined ? null : dow;
}

export function parseWeekdayList(daysPart: string): number[] | null {
  const norm = daysPart
    .toLowerCase()
    .replace(/\s+и\s+/g, " ")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!norm) return [];
  const tokens = norm.split(/\s+/).filter(Boolean);
  const set = new Set<number>();
  for (const t of tokens) {
    const d = tokenToDow(t);
    if (d === null) return null;
    set.add(d);
  }
  return [...set].sort((a, b) => a - b);
}

export function parseDaysAndTime(arg: string): { days: number[]; hour: number; minute: number } | null {
  const m = arg.trim().match(/\s+(\d{1,2}):(\d{2})$/);
  if (!m || m.index === undefined) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) return null;
  const daysPart = arg.slice(0, m.index).trim();
  const days = parseWeekdayList(daysPart);
  if (days === null) return null;
  return { days, hour, minute };
}

function jsonToNumArray(j: unknown): number[] {
  if (!Array.isArray(j)) return [];
  return j.filter((x): x is number => typeof x === "number" && x >= 0 && x <= 6);
}

function dowLabelRu(d: number): string {
  const names = ["вс", "пн", "вт", "ср", "чт", "пт", "сб"];
  return names[d] ?? String(d);
}

function parsePositiveIntIds(arg: string): number[] {
  const parts = arg.split(/[\s,;]+/).filter(Boolean);
  const out: number[] = [];
  for (const p of parts) {
    const raw = p.replace(/^\+/, "").trim();
    if (!/^\d+$/.test(raw)) continue;
    const n = parseInt(raw, 10);
    if (n > 0) out.push(n);
  }
  return [...new Set(out)];
}

export type LessonAnnounceScheduleDeps = {
  prisma: PrismaClient;
  env: EnvShape;
};

async function sendReminderToAllRecipients(
  telegram: import("telegraf").Telegram,
  prisma: PrismaClient,
  recipientIds: number[],
  intro: string,
): Promise<void> {
  for (const rid of recipientIds) {
    try {
      await telegram.sendMessage(rid, intro);
      await sendLessonAnnouncePreflightToUser(telegram, prisma, rid);
    } catch (e) {
      console.error(`[lessonAnnounceSchedule] reminder DM uid=${rid}:`, e);
    }
  }
}

export async function runLessonAnnounceScheduleTick(
  telegram: import("telegraf").Telegram,
  d: LessonAnnounceScheduleDeps,
): Promise<void> {
  await runLessonAnnouncePublishSlotsTick(telegram, d).catch((e) => {
    console.error("[lessonAnnouncePublishSlots] tick:", e);
  });

  const row = await d.prisma.lessonAnnounceSchedule.findUnique({ where: { id: 1 } });
  if (!row?.enabled) return;

  let wall: ReturnType<typeof getWallClockInTimeZone>;
  try {
    wall = getWallClockInTimeZone(new Date(), LESSON_ANNOUNCE_WALL_TZ);
  } catch (e) {
    console.error("[lessonAnnounceSchedule] wall clock:", e);
    return;
  }

  const recipientIds = resolveLessonScheduleReminderRecipients(d.env, row.reminderExtraRecipientTgIdsJson);
  if (recipientIds.length === 0) {
    console.warn(
      "[lessonAnnounceSchedule] Нет получателей: задайте BOT_CREATOR_TELEGRAM_USER_ID или CONTENT_MODERATION_TELEGRAM_USER_ID в .env и при необходимости /lesson_announce_schedule target.",
    );
    return;
  }

  const remDays = jsonToNumArray(row.reminderWeekdaysJson);

  const remKey =
    remDays.length > 0 &&
    remDays.includes(wall.dow) &&
    wall.hour === row.reminderHour &&
    wall.minute === row.reminderMinute
      ? `r-${wall.ymd}-${row.reminderHour}:${String(row.reminderMinute).padStart(2, "0")}`
      : null;

  const data: { lastReminderSlotKey?: string } = {};
  let sendReminder = false;

  if (remKey && row.lastReminderSlotKey !== remKey) {
    data.lastReminderSlotKey = remKey;
    sendReminder = true;
  }

  if (Object.keys(data).length > 0) {
    await d.prisma.lessonAnnounceSchedule.update({ where: { id: 1 }, data });
  }

  if (sendReminder) {
    const intro =
      "⏰ Напоминание по расписанию (московское время): пора **выложить пост с анонсом встречи в группу** клуба.\n\n" +
      "Ниже — префлайт: версия, которая сейчас готова к отправке. Текст можно обновить через /lesson_announce. " +
      "В группу — /lesson_announce_send или авто-по слотам: /lesson_announce_publish_slots.";
    await sendReminderToAllRecipients(telegram, d.prisma, recipientIds, intro);
  }
}

export function registerLessonAnnounceSchedule(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("lesson_announce_schedule", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    const uid = ctx.from?.id;
    if (uid == null) return;

    const raw = ctx.message && "text" in ctx.message ? extractAfterCommand(ctx.message.text) : "";
    if (!raw) {
      await showScheduleHelp(ctx, prisma, env);
      return;
    }

    const lower = raw.toLowerCase();
    if (lower === "help" || lower === "?" || lower === "справка") {
      await showScheduleHelp(ctx, prisma, env);
      return;
    }

    const row = await prisma.lessonAnnounceSchedule.findUnique({ where: { id: 1 } });
    if (!row) {
      await ctx.reply("Запись расписания в базе данных не найдена — нужно обновить структуру базы на сервере.");
      return;
    }

    const head = raw.split(/\s+/)[0]?.toLowerCase() ?? "";

    try {
      if (head === "on") {
        await prisma.lessonAnnounceSchedule.update({
          where: { id: 1 },
          data: { enabled: true },
        });
        await ctx.reply(
          "Расписание включено. Напоминания (московское время) уйдут создателю из .env и всем id из /lesson_announce_schedule target show. Настройки: /lesson_announce_schedule show",
        );
        return;
      }
      if (head === "off") {
        await prisma.lessonAnnounceSchedule.update({ where: { id: 1 }, data: { enabled: false } });
        await ctx.reply("Расписание выключено.");
        return;
      }
      if (head === "show") {
        await showScheduleStatus(ctx, prisma, env, row);
        return;
      }
      if (head === "target") {
        const arg = raw.slice(raw.indexOf(head) + head.length).trim();
        if (!arg || arg.toLowerCase() === "help" || arg === "?") {
          await ctx.reply(
            "Кому ещё слать напоминания вместе с создателем из .env (BOT_CREATOR_TELEGRAM_USER_ID или CONTENT_MODERATION_TELEGRAM_USER_ID):\n\n" +
              "/lesson_announce_schedule target 123456789 987654321 — id участников Картеля в Telegram (через пробел или запятую)\n" +
              "/lesson_announce_schedule target show — показать список\n" +
              "/lesson_announce_schedule target clear — убрать всех дополнительных (останется только создатель из .env)",
          );
          return;
        }
        if (arg.toLowerCase() === "show") {
          const extras = parseCartelIdsFromJson(row.reminderExtraRecipientTgIdsJson);
          const primary = resolveLessonScheduleReminderRecipients(env, [])[0];
          await ctx.reply(
            `Создатель (из .env, всегда в списке): ${primary ?? "не задан — проверьте BOT_CREATOR_TELEGRAM_USER_ID и CONTENT_MODERATION_TELEGRAM_USER_ID"}\n` +
              `Дополнительные id: ${extras.length ? extras.join(", ") : "(нет)"}`,
          );
          return;
        }
        if (arg.toLowerCase() === "clear") {
          await prisma.lessonAnnounceSchedule.update({
            where: { id: 1 },
            data: { reminderExtraRecipientTgIdsJson: [] },
          });
          await ctx.reply("Дополнительные получатели удалены. Напоминания пойдут только создателю из .env.");
          return;
        }
        const ids = parsePositiveIntIds(arg);
        if (ids.length === 0) {
          await ctx.reply("Укажите один или несколько числовых id Telegram, например:\n/lesson_announce_schedule target 123456789");
          return;
        }
        const bad: number[] = [];
        for (const id of ids) {
          if (!(await isCartelMember(prisma, env, id))) bad.push(id);
        }
        if (bad.length > 0) {
          await ctx.reply(
            "Эти id не входят в Картель (ни в список из /cartel_set, ни создатель из .env): " +
              bad.join(", ") +
              ". Исправьте и повторите.",
          );
          return;
        }
        const primary = resolveLessonScheduleReminderRecipients(env, [])[0];
        if (primary != null) {
          const dup = ids.filter((id) => id === primary);
          if (dup.length > 0) {
            await ctx.reply(
              `Id ${primary} уже получает напоминания как создатель из .env — не добавляйте его в target. Уберите его из команды.`,
            );
            return;
          }
        }
        await prisma.lessonAnnounceSchedule.update({
          where: { id: 1 },
          data: { reminderExtraRecipientTgIdsJson: ids },
        });
        await ctx.reply(`Сохранено дополнительных получателей: ${ids.join(", ")}. Полный список: /lesson_announce_schedule target show`);
        return;
      }
      if (head === "remind" || head === "reminder") {
        const arg = raw.slice(raw.indexOf(head) + head.length).trim();
        if (!arg || arg.toLowerCase() === "clear" || arg.toLowerCase() === "выкл" || arg.toLowerCase() === "off") {
          await prisma.lessonAnnounceSchedule.update({
            where: { id: 1 },
            data: { reminderWeekdaysJson: [] },
          });
          await ctx.reply("Расписание напоминаний сброшено (дни пусты — слот не сработает).");
          return;
        }
        const parsed = parseDaysAndTime(arg);
        if (!parsed || parsed.days.length === 0) {
          await ctx.reply(
            "Формат (время **московское**): /lesson_announce_schedule remind вт сб 12:00\nили remind clear — сбросить дни.",
          );
          return;
        }
        await prisma.lessonAnnounceSchedule.update({
          where: { id: 1 },
          data: {
            reminderWeekdaysJson: parsed.days,
            reminderHour: parsed.hour,
            reminderMinute: parsed.minute,
          },
        });
        await ctx.reply(
          `Ок: напоминание «пора выложить пост в группу» — ${parsed.days.map(dowLabelRu).join(", ")} в ${String(parsed.hour).padStart(2, "0")}:${String(parsed.minute).padStart(2, "0")} по Москве (${LESSON_ANNOUNCE_WALL_TZ}).`,
        );
        return;
      }

      await ctx.reply("Не понял команду. Отправьте /lesson_announce_schedule без аргументов — там справка.");
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      await ctx.reply(`Ошибка: ${m}`);
    }
  });
}

async function showScheduleHelp(ctx: Context, prisma: PrismaClient, env: EnvShape): Promise<void> {
  const row = await prisma.lessonAnnounceSchedule.findUnique({ where: { id: 1 } });
  await ctx.reply(
    "⏱ Расписание напоминаний об анонсе встречи\n\n" +
      "Время **всегда московское** (Europe/Moscow). Напоминания уходят в личку **создателю** из .env (BOT_CREATOR_TELEGRAM_USER_ID или CONTENT_MODERATION_TELEGRAM_USER_ID) " +
      "и **дополнительным** участникам Картеля, если задать их id командой target.\n\n" +
      "В группу пост можно отправить вручную (/lesson_announce_send) или по календарю: /lesson_announce_publish_slots.\n\n" +
      "Команды:\n" +
      "/lesson_announce_schedule show — текущие настройки\n" +
      "/lesson_announce_schedule on или off — включить / выключить\n" +
      "/lesson_announce_schedule target … — доп. получатели ЛС (см. /lesson_announce_schedule target help)\n" +
      "/lesson_announce_schedule remind вт сб 12:00 — когда присылать напоминание «пора выложить пост в группу» (+ префлайт)\n" +
      "remind clear — сбросить дни\n\n" +
      "Дни: пн вт ср чт пт сб вс или полные русские названия. В конце строки время ЧЧ:ММ по Москве.\n\n" +
      "Ниже — текущие значения из базы.",
  );
  if (row) await showScheduleStatus(ctx, prisma, env, row);
}

async function showScheduleStatus(
  ctx: Context,
  prisma: PrismaClient,
  env: EnvShape,
  row: {
    enabled: boolean;
    reminderWeekdaysJson: unknown;
    reminderHour: number;
    reminderMinute: number;
    reminderExtraRecipientTgIdsJson: unknown;
  },
): Promise<void> {
  const rd = jsonToNumArray(row.reminderWeekdaysJson);
  const rh = `${String(row.reminderHour).padStart(2, "0")}:${String(row.reminderMinute).padStart(2, "0")}`;
  const extras = parseCartelIdsFromJson(row.reminderExtraRecipientTgIdsJson);
  const all = resolveLessonScheduleReminderRecipients(env, row.reminderExtraRecipientTgIdsJson);
  await ctx.reply(
    `Текущее расписание\n` +
      `• Включено: ${row.enabled ? "да" : "нет"}\n` +
      `• Часовой пояс: ${LESSON_ANNOUNCE_WALL_TZ} (фиксировано)\n` +
      `• Кому слать ЛС: ${all.length ? all.join(", ") : "(задайте .env — см. выше)"}\n` +
      `  — доп. id из target: ${extras.length ? extras.join(", ") : "(нет)"}\n` +
      `• Напоминание «пора выложить пост в группу»: ${rd.length ? rd.map(dowLabelRu).join(", ") + " в " + rh + " МСК" : "не задано"}`,
  );
}

export function startLessonAnnounceScheduleTimer(
  telegram: import("telegraf").Telegram,
  d: LessonAnnounceScheduleDeps,
): NodeJS.Timeout {
  return setInterval(() => {
    void runLessonAnnounceScheduleTick(telegram, d).catch((e) => {
      console.error("[lessonAnnounceSchedule] tick:", e);
    });
  }, TICK_MS);
}

export { getWallClockInTimeZone, LESSON_ANNOUNCE_WALL_TZ } from "./lessonAnnounceWallClock.js";
