import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../env.js";
import { requirePrivateCartelMember } from "../admin/cartelAuth.js";
import {
  announceDestinationsConfigured,
  resolveAnnouncePublishDestinations,
} from "../modules/shared/publishTargets.js";
import { getChatRoutingSnapshot, type BotListenMode } from "../runtimeTracked.js";
import { publishLessonAnnounceBroadcast } from "./lessonAnnounceBroadcast.js";
import { getWallClockInTimeZone, LESSON_ANNOUNCE_WALL_TZ } from "./lessonAnnounceWallClock.js";
import { resolveLessonScheduleReminderRecipients } from "./lessonAnnounceScheduleRecipients.js";
import { readLessonAnnounceReady, writeLessonAnnounceReady } from "./lessonAnnounceCache.js";
import { normalizePollForTelegram } from "./lessonAnnounceAttendancePoll.js";
import { randomUUID } from "node:crypto";

export type LessonAnnouncePublishSlot = {
  id: string;
  ymd: string;
  hour: number;
  minute: number;
  place: string;
  fired: boolean;
};

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** DD.MM.YYYY HH:mm или YYYY-MM-DD HH:mm, дальше — место (может быть пусто). */
export function parsePublishSlotLine(raw: string): { ymd: string; hour: number; minute: number; place: string } | null {
  const t = raw.trim();
  if (!t) return null;

  const dmy = t.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\s+(\d{1,2}):(\d{2})(?:\s+([\s\S]*))?$/i);
  if (dmy) {
    const d = Number(dmy[1]);
    const mo = Number(dmy[2]);
    const y = Number(dmy[3]);
    const hour = Number(dmy[4]);
    const minute = Number(dmy[5]);
    const place = (dmy[6] ?? "").trim();
    if (![d, mo, y, hour, minute].every((x) => Number.isInteger(x))) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, mo - 1, d, 12, 0, 0));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return { ymd: `${y}-${pad2(mo)}-${pad2(d)}`, hour, minute, place };
  }

  const iso = t.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})(?:\s+([\s\S]*))?$/i);
  if (iso) {
    const y = Number(iso[1]);
    const mo = Number(iso[2]);
    const d = Number(iso[3]);
    const hour = Number(iso[4]);
    const minute = Number(iso[5]);
    const place = (iso[6] ?? "").trim();
    if (![y, mo, d, hour, minute].every((x) => Number.isInteger(x))) return null;
    if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const dt = new Date(Date.UTC(y, mo - 1, d, 12, 0, 0));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return { ymd: `${y}-${pad2(mo)}-${pad2(d)}`, hour, minute, place };
  }

  return null;
}

function slotsFromJson(j: unknown): LessonAnnouncePublishSlot[] {
  if (!Array.isArray(j)) return [];
  const out: LessonAnnouncePublishSlot[] = [];
  for (const x of j) {
    if (!x || typeof x !== "object") continue;
    const o = x as Record<string, unknown>;
    const id = typeof o.id === "string" ? o.id : "";
    const ymd = typeof o.ymd === "string" ? o.ymd : "";
    const hour = typeof o.hour === "number" ? o.hour : NaN;
    const minute = typeof o.minute === "number" ? o.minute : NaN;
    const place = typeof o.place === "string" ? o.place : "";
    const fired = o.fired === true;
    if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) continue;
    if (!Number.isInteger(hour) || hour < 0 || hour > 23) continue;
    if (!Number.isInteger(minute) || minute < 0 || minute > 59) continue;
    out.push({ id, ymd, hour, minute, place, fired });
  }
  return out;
}

async function ensurePublishRow(prisma: PrismaClient): Promise<void> {
  await prisma.lessonAnnouncePublishSlots.upsert({
    where: { id: 1 },
    create: { id: 1, frozen: false, slotsJson: [] },
    update: {},
  });
}

function extractAfterCommand(text: string): string {
  const m = text.trim().match(/^\/lesson_announce_publish_slots(?:@\w+)?\s*([\s\S]*)$/i);
  return (m?.[1] ?? "").trim();
}

export type LessonAnnouncePublishDeps = {
  prisma: PrismaClient;
  env: EnvShape;
};

export async function runLessonAnnouncePublishSlotsTick(
  telegram: import("telegraf").Telegram,
  d: LessonAnnouncePublishDeps,
): Promise<void> {
  const row = await d.prisma.lessonAnnouncePublishSlots.findUnique({ where: { id: 1 } });
  if (!row || row.frozen) return;

  const sched = await d.prisma.lessonAnnounceSchedule.findUnique({
    where: { id: 1 },
    select: { reminderExtraRecipientTgIdsJson: true },
  });

  let wall: ReturnType<typeof getWallClockInTimeZone>;
  try {
    wall = getWallClockInTimeZone(new Date(), LESSON_ANNOUNCE_WALL_TZ);
  } catch (e) {
    console.error("[lessonAnnouncePublishSlots] wall clock:", e);
    return;
  }

  const slots = slotsFromJson(row.slotsJson);
  const toFire = slots.filter(
    (s) => !s.fired && s.ymd === wall.ymd && s.hour === wall.hour && s.minute === wall.minute,
  );
  if (toFire.length === 0) return;

  const ready = await readLessonAnnounceReady(d.prisma);
  const routing = await getChatRoutingSnapshot(d.prisma);
  const listenMode: BotListenMode = routing.listenMode;
  const dest = resolveAnnouncePublishDestinations(d.env, listenMode);
  const recipientIds = resolveLessonScheduleReminderRecipients(
    d.env,
    sched?.reminderExtraRecipientTgIdsJson ?? [],
  );

  async function dmRecipients(text: string): Promise<void> {
    for (const rid of recipientIds) {
      try {
        await telegram.sendMessage(rid, text);
      } catch (e) {
        console.error(`[lessonAnnouncePublishSlots] DM uid=${rid}:`, e);
      }
    }
  }

  const markFired = async (ids: Set<string>): Promise<void> => {
    const next = slots.map((s) => (ids.has(s.id) ? { ...s, fired: true } : s));
    await d.prisma.lessonAnnouncePublishSlots.update({
      where: { id: 1 },
      data: { slotsJson: next },
    });
  };

  const firedIds = new Set<string>();

  if (!ready?.text.trim()) {
    await dmRecipients(
      "⏰ Сработал слот авто-публикации анонса, но в боте ещё нет сохранённого текста анонса. " +
        "Соберите анонс через /lesson_announce и дождитесь следующего слота или опубликуйте вручную: /lesson_announce_send.",
    );
    for (const s of toFire) firedIds.add(s.id);
    await markFired(firedIds);
    return;
  }

  if (!announceDestinationsConfigured(dest)) {
    await dmRecipients(
      "⏰ Слот авто-публикации, но некуда слать анонс (TELEGRAM_CHANNEL_ID, MAIN_CHAT_ID, bot_listen). Анонс не отправлен.",
    );
    for (const s of toFire) firedIds.add(s.id);
    await markFired(firedIds);
    return;
  }

  for (const slot of toFire) {
    const placeLine =
      slot.place.trim() === "" ? "" : `\n\n📍 ${slot.place.trim()}`;
    const body = `${ready.text.trim()}${placeLine}`;
    const fid = ready.fileId;
    const { question: pollQ, options: pollOpts } = normalizePollForTelegram(
      ready.pollQuestion,
      ready.pollOptions,
    );

    const pub = await publishLessonAnnounceBroadcast(telegram, d.env, listenMode, {
      text: body,
      fileId: fid,
      pollQuestion: pollQ,
      pollOptions: pollOpts,
    });
    if (!pub.ok) {
      await dmRecipients(`❌ Авто-публикация не удалась: ${pub.error}`);
      console.error("[lessonAnnouncePublishSlots] publish:", pub.error);
      continue;
    }
    try {
      await writeLessonAnnounceReady(d.prisma, ready.text.trim(), fid, pollQ, pollOpts);
      await dmRecipients(
        `✅ Авто-публикация анонса выполнена (${slot.ymd} ${pad2(slot.hour)}:${pad2(slot.minute)}${slot.place.trim() ? ", " + slot.place.trim() : ""}).\nЦели: ${pub.hint}`,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await dmRecipients(`❌ Авто-публикация не удалась: ${msg}`);
      console.error("[lessonAnnouncePublishSlots] publish:", e);
      continue;
    }
    firedIds.add(slot.id);
  }

  if (firedIds.size > 0) await markFired(firedIds);
}

async function showPublishHelp(ctx: Context, prisma: PrismaClient): Promise<void> {
  await ensurePublishRow(prisma);
  const row = await prisma.lessonAnnouncePublishSlots.findUnique({ where: { id: 1 } });
  const n = slotsFromJson(row?.slotsJson).filter((s) => !s.fired).length;
  await ctx.reply(
    "📅 Авто-публикация анонса по дате и времени\n\n" +
      "Бот в указанный момент по **московскому времени** (как и /lesson_announce_schedule remind) " +
      "сам отправит **последний сохранённый** текст и картинку анонса в целевые чаты клуба. " +
      "К тексту можно добавить строку «место» для этого слота.\n\n" +
      "**/lesson_announce_publish_slots add** дата время место\n" +
      "Примеры одной строкой:\n" +
      "• /lesson_announce_publish_slots add 24.04.2026 19:00 Ереван, ул. Абовяна 10\n" +
      "• /lesson_announce_publish_slots add 2026-04-24 19:00\n\n" +
      "/lesson_announce_publish_slots list — список слотов (не сработавшие)\n" +
      "/lesson_announce_publish_slots clear — удалить все слоты\n" +
      "/lesson_announce_publish_stop — заморозить авто-публикацию по слотам\n" +
      "/lesson_announce_publish_resume — снова разрешить слоты\n\n" +
      `Сейчас слотов в ожидании: ${n}. Заморозка: ${row?.frozen ? "да" : "нет"}.`,
  );
}

export function registerLessonAnnouncePublishSlots(bot: Telegraf, prisma: PrismaClient, env: EnvShape): void {
  bot.command("lesson_announce_publish_slots", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ensurePublishRow(prisma);

    const raw = ctx.message && "text" in ctx.message ? extractAfterCommand(ctx.message.text) : "";
    if (!raw) {
      await showPublishHelp(ctx, prisma);
      return;
    }

    const head = raw.split(/\s+/)[0]?.toLowerCase() ?? "";
    const arg = raw.slice(raw.indexOf(head) + head.length).trim();

    try {
      if (head === "help" || head === "?" || head === "справка") {
        await showPublishHelp(ctx, prisma);
        return;
      }
      if (head === "list") {
        const row = await prisma.lessonAnnouncePublishSlots.findUnique({ where: { id: 1 } });
        const slots = slotsFromJson(row?.slotsJson).filter((s) => !s.fired);
        if (slots.length === 0) {
          await ctx.reply("Список слотов пуст (или все уже сработали). Добавьте: /lesson_announce_publish_slots add …");
          return;
        }
        const lines = slots.map(
          (s) =>
            `• ${s.ymd} ${pad2(s.hour)}:${pad2(s.minute)}${s.place.trim() ? " — " + s.place.trim() : ""} (id: ${s.id})`,
        );
        await ctx.reply("Ожидающие слоты:\n" + lines.join("\n"));
        return;
      }
      if (head === "clear") {
        await prisma.lessonAnnouncePublishSlots.update({
          where: { id: 1 },
          data: { slotsJson: [] },
        });
        await ctx.reply("Все слоты авто-публикации удалены.");
        return;
      }
      if (head === "add") {
        if (!arg) {
          await ctx.reply("Укажите дату, время и при желании место, например:\n/lesson_announce_publish_slots add 24.04.2026 19:00 Ереван");
          return;
        }
        const parsed = parsePublishSlotLine(arg);
        if (!parsed) {
          await ctx.reply(
            "Не разобрал дату/время. Форматы:\n" +
              "ДД.ММ.ГГГГ ЧЧ:ММ текст места\n" +
              "или ГГГГ-ММ-ДД ЧЧ:ММ текст места",
          );
          return;
        }
        const row = await prisma.lessonAnnouncePublishSlots.findUnique({ where: { id: 1 } });
        const slots = slotsFromJson(row?.slotsJson);
        const slot: LessonAnnouncePublishSlot = {
          id: randomUUID(),
          ymd: parsed.ymd,
          hour: parsed.hour,
          minute: parsed.minute,
          place: parsed.place,
          fired: false,
        };
        slots.push(slot);
        await prisma.lessonAnnouncePublishSlots.update({
          where: { id: 1 },
          data: { slotsJson: slots },
        });
        await ctx.reply(
          `Слот добавлен: ${slot.ymd} ${pad2(slot.hour)}:${pad2(slot.minute)}` +
            (slot.place.trim() ? ` (${slot.place.trim()})` : "") +
            "\nВремя слота — московское. Заморозка: /lesson_announce_publish_stop",
        );
        return;
      }

      await ctx.reply("Не понял. Отправьте /lesson_announce_publish_slots без аргументов — справка.");
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      await ctx.reply(`Ошибка: ${m}`);
    }
  });

  bot.command("lesson_announce_publish_stop", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ensurePublishRow(prisma);
    await prisma.lessonAnnouncePublishSlots.update({ where: { id: 1 }, data: { frozen: true } });
    await ctx.reply("Авто-публикация по слотам **заморожена**. Напоминания по расписанию /lesson_announce_schedule по-прежнему могут приходить. Снять заморозку: /lesson_announce_publish_resume");
  });

  bot.command("lesson_announce_publish_resume", async (ctx) => {
    if (!(await requirePrivateCartelMember(ctx, prisma, env))) return;
    await ensurePublishRow(prisma);
    await prisma.lessonAnnouncePublishSlots.update({ where: { id: 1 }, data: { frozen: false } });
    await ctx.reply("Авто-публикация по слотам снова **включена** (если в списке есть несработавшие слоты).");
  });
}
