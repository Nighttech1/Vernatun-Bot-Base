import type { Context, Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import { isBroadcasterAdmin } from "../broadcaster/broadcasterAdmin.js";
import { refreshCalendar } from "./service.js";

import { packInviteStatsMessages } from "../broadcaster/inviteStatsReport.js";

export const nextInvite = new Map<number, string>();

export async function upcomingGuestLists(db: PrismaClient, now = new Date()) {
  const meetings = await db.event.findMany({
    where: { sourceId: { not: null }, status: "published", startAt: { gt: now } },
    orderBy: [{ startAt: "asc" }, { id: "asc" }],
    select: {
      startAt: true, title: true,
      bookings: {
        where: { status: "confirmed" },
        orderBy: [{ reservedAt: "asc" }, { id: "asc" }],
        select: { channel: true, user: { select: { tgId: true, displayName: true, username: true } } },
      },
    },
  });
  const blocks = meetings.flatMap((meeting, index) => {
    if (index > 0 && !meeting.bookings.some(b => b.channel === "telegram" || b.channel === "ig_bio")) return [];
    const date = meeting.startAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" });
    const names = meeting.bookings.map(({ user }, i) => {
      const handle = user.username ? "@" + user.username : "";
      return (i + 1) + ". " + ([user.displayName, handle].filter(Boolean).join(" · ") || String(user.tgId));
    });
    return [[date + " МСК · " + meeting.title, "Записаны: " + names.length, ...names].join("\n")];
  });
  return packInviteStatsMessages(["Запись на предстоящие встречи", ...(blocks.length ? blocks : ["В расписании пока нет будущих встреч."])]);
}

export async function calendarReport(
  ctx: Context,
  db: PrismaClient,
  days = 30,
) {
  const since = new Date(Date.now() - days * 86400000);
  const [visits, booked, ig, attendance, confirmations, cancellations] = await Promise.all([
    db.calendarVisit.count({
      where: { channel: "ig_bio", createdAt: { gte: since } },
    }),
    db.booking.count({
      where: {
        event: { sourceId: { not: null } },
        status: "confirmed",
        reservedAt: { gte: since },
      },
    }),
    db.booking.count({
      where: {
        status: "confirmed",
        channel: "ig_bio",
        reservedAt: { gte: since },
      },
    }),
    db.booking.count({ where: { attendedAt: { gte: since } } }),
    db.registrationAction.count({ where: { action: "book", createdAt: { gte: since } } }),
    db.registrationAction.count({ where: { action: "cancel", createdAt: { gte: since } } }),
  ]);
  await ctx.reply(
    `Афиша за ${days} дн.\nОткрытия ig_bio: ${visits}\nПодтверждения: ${confirmations} · отмены: ${cancellations}\nАктивные записи за период: ${booked}, из ig_bio: ${ig}\nОтмечено посещений: ${attendance}\n/calendar_events — список по встречам`,
  );
}

export function registerCalendarAdmin(
  bot: Telegraf,
  db: PrismaClient,
  env: EnvShape,
) {
  const allowed = async (ctx: Context) =>
    ctx.chat?.type === "private" &&
    !!ctx.from &&
    (await isBroadcasterAdmin(db, env, ctx.from.id));
  bot.command("calendar_stats", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const days = Number(ctx.message.text.split(/\s+/)[1] || 30);
    if (!Number.isInteger(days) || days < 1 || days > 366) {
      await ctx.reply("/calendar_stats 30");
      return;
    }
    await calendarReport(ctx, db, days);
  });
  bot.command("calendar_events", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const sync = await refreshCalendar(db);
    const events = await db.event.findMany({
      where: {
        sourceId: { not: null },
        startAt: { gte: new Date(Date.now() - 30 * 86400000) },
      },
      orderBy: { startAt: "asc" },
    });
    if (sync.stale)
      await ctx.reply(
        "Источник временно недоступен. Показываю сохранённое расписание.",
      );
    if (!events.length) await ctx.reply("В расписании пока нет встреч.");
    for (const e of events)
      await ctx.reply(
        `${e.startAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} · ${e.title}\n/roster ${e.sourceId}`,
      );
  });
  bot.command("roster", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const [, sourceId, rawPage] = ctx.message.text.trim().split(/\s+/);
    if (!sourceId) {
      await ctx.reply("/roster ID [страница]");
      return;
    }
    const page = Math.max(1, Number(rawPage || 1));
    if (!Number.isSafeInteger(page) || page > 10000) return;
    const e = await db.event.findUnique({ where: { sourceId } });
    if (!e) {
      await ctx.reply("Встреча не найдена.");
      return;
    }
    const where = { eventId: e.id, status: "confirmed" as const };
    const [rows, total, ig, attended, cancelled] = await Promise.all([
      db.booking.findMany({
        where,
        include: { user: true },
        orderBy: { id: "asc" },
        take: 15,
        skip: (page - 1) * 15,
      }),
      db.booking.count({ where }),
      db.booking.count({ where: { ...where, channel: "ig_bio" } }),
      db.booking.count({ where: { ...where, attendedAt: { not: null } } }),
      db.booking.count({ where: { eventId: e.id, status: "cancelled" } }),
    ]);
    const lines = rows.map(
      (b) =>
        `${b.attendedAt ? "✓" : "·"} ${(b.user.displayName || b.user.username || String(b.user.tgId)).slice(0, 80)}  /attend_${b.id}`,
    );
    await ctx.reply(
      [
        e.title,
        `Записаны: ${total} · из ig_bio: ${ig} · пришли: ${attended} · отменили: ${cancelled}`,
        ...lines,
        ...(page * 15 < total ? [`Ещё: /roster ${sourceId} ${page + 1}`] : []),
      ].join("\n"),
    );
  });
  bot.hears(/^\/attend_([a-z0-9]+)$/, async (ctx) => {
    if (!(await allowed(ctx))) return;
    const now = new Date();
    const result = await db.booking.updateMany({
      where: {
        id: ctx.match[1],
        status: "confirmed",
        attendedAt: null,
        event: {
          sourceId: { not: null },
          status: { in: ["published", "completed"] },
          startAt: { lte: new Date(now.getTime() + 3600000) },
        },
      },
      data: { attendedAt: now },
    });
    await ctx.reply(
      result.count
        ? "Посещение отмечено."
        : "Запись уже отмечена или отметка сейчас недоступна.",
    );
  });
  bot.command("calendar_terms", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const [, sourceId, seats, fee, price] = ctx.message.text
      .trim()
      .split(/\s+/);
    if (
      !sourceId ||
      !/^(?:unknown|closed|[1-9]\d{0,3})$/.test(seats || "") ||
      !["unknown", "free", "venue", "transfer"].includes(fee || "") ||
      (price && (fee !== "venue" || !/^\d{1,5}$/.test(price)))
    ) {
      await ctx.reply(
        "/calendar_terms ID места условия [рубли]\nМеста: число, unknown или closed. Условия: free, unknown, venue или transfer (400 ₽).",
      );
      return;
    }
    const maxCapacity = /^\d+$/.test(seats!) ? Number(seats) : null;
    const amount =
      fee === "transfer"
        ? 40000
        : fee === "free"
          ? 0
          : price
            ? Number(price) * 100
            : null;
    const message = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE source_id = ${sourceId} FOR UPDATE`;
      const e = await tx.event.findUnique({
        where: { sourceId },
        include: {
          _count: { select: { bookings: { where: { status: "confirmed" } } } },
        },
      });
      if (!e || e.status !== "published" || e.startAt <= new Date())
        return "Встреча недоступна.";
      if (maxCapacity !== null && maxCapacity < e._count.bookings)
        return "Лимит меньше числа подтверждённых записей.";
      if (e.broadcastId && (fee === "transfer") !== (e.feeMode === "transfer"))
        return "У встречи уже есть рассылка с другими условиями.";
      await tx.event.update({
        where: { id: e.id },
        data: {
          bookingClosed: seats === "closed",
          ...(seats === "closed" ? {} : { maxCapacity }),
          feeMode: fee,
          price: amount,
        },
      });
      return "Условия записи обновлены.";
    });
    await ctx.reply(message);
  });
  bot.command("calendar_invite", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const id = ctx.message.text.trim().split(/\s+/)[1];
    nextInvite.delete(ctx.from.id);
    if (!id || id === "off") {
      await ctx.reply(
        "Привязка снята. /calendar_invite ID — выбрать встречу для следующего превью.",
      );
      return;
    }
    const sync = await refreshCalendar(db, true);
    const e = await db.event.findUnique({ where: { sourceId: id } });
    if (
      sync.stale ||
      !e ||
      e.status !== "published" ||
      e.startAt <= new Date() ||
      e.broadcastId
    ) {
      await ctx.reply("Встреча недоступна для привязки.");
      return;
    }
    nextInvite.set(ctx.from.id, id);
    await ctx.reply(
      `Для следующего превью выбрана встреча «${e.title}». Проверьте ID перед отправкой.`,
    );
  });
}
