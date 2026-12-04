import { Markup, type Context, type Telegraf } from "telegraf";
import type { PrismaClient } from "@prisma/client";
import type { EnvShape } from "../../env.js";
import { isBroadcasterAdmin } from "../broadcaster/broadcasterAdmin.js";
import { refreshCalendar } from "./service.js";

import { packInviteStatsMessages } from "../broadcaster/inviteStatsReport.js";

export async function upcomingGuestLists(db: PrismaClient, now = new Date()) {
  const meetings = await db.event.findMany({
    where: { sourceId: { not: null }, status: "published", startAt: { gt: now } },
    orderBy: [{ startAt: "asc" }, { id: "asc" }],
    select: {
      startAt: true, title: true,
      bookings: {
        where: { status: "confirmed" },
        orderBy: [{ reservedAt: "asc" }, { id: "asc" }],
        select: { user: { select: { tgId: true, displayName: true, username: true } } },
      },
    },
  });
  const blocks = meetings.map((meeting) => {
    const date = meeting.startAt.toLocaleString("ru-RU", { timeZone: "Europe/Moscow", dateStyle: "short", timeStyle: "short" });
    const names = meeting.bookings.map(({ user }, i) => {
      const handle = user.username ? "@" + user.username : "";
      return (i + 1) + ". " + ([user.displayName, handle].filter(Boolean).join(" · ") || String(user.tgId));
    });
    return [date + " МСК · " + meeting.title, "Записаны: " + names.length, ...names].join("\n");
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
    Markup.inlineKeyboard([Markup.button.callback("Списки участников по встречам", "cal:events:1")]),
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
  async function showEvents(ctx: Context, page: number) {
    const pageSize = 8;
    const events = await db.event.findMany({
      where: { sourceId: { not: null } },
      orderBy: [{ startAt: "desc" }, { id: "asc" }],
      skip: (page - 1) * pageSize,
      take: pageSize + 1,
      select: { id: true, title: true, startAt: true, sourceId: true },
    });
    if (!events.length) {
      await ctx.reply("На этой странице нет встреч.");
      return;
    }
    const buttons = events.slice(0, pageSize).map((event) => {
      const date = event.startAt.toLocaleString("ru-RU", {
        timeZone: "Europe/Moscow", day: "numeric", month: "short",
        hour: "2-digit", minute: "2-digit",
      });
      return [Markup.button.callback(`${date} · ${event.title.slice(0, 40)}`, `cal:roster:${event.id}:1`)];
    });
    const pagination = [];
    if (page > 1) pagination.push(Markup.button.callback("← Назад", `cal:events:${page - 1}`));
    if (events.length > pageSize) pagination.push(Markup.button.callback("Далее →", `cal:events:${page + 1}`));
    if (pagination.length) buttons.push(pagination);
    const rows = events.slice(0, pageSize).map((event, index) => {
      const date = event.startAt.toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" });
      return `${index + 1}. ${date} · ${event.title.slice(0, 80)}
ID: ${event.sourceId}`;
    });
    await ctx.reply(["Выберите встречу", ...rows, "Ссылки: /calendar_links"].join("\n\n"), Markup.inlineKeyboard(buttons));
  }
  bot.command("calendar_events", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const sync = await refreshCalendar(db);
    if (sync.stale) await ctx.reply("Источник временно недоступен. Показываю сохранённое расписание.");
    await showEvents(ctx, 1);
  });
  bot.action(/^cal:events:(\d{1,4})$/, async (ctx) => {
    await ctx.answerCbQuery();
    if (!(await allowed(ctx))) return;
    if (ctx.match[1] === "1") await refreshCalendar(db);
    await showEvents(ctx, Math.max(1, Number(ctx.match[1])));
  });
  async function showRoster(ctx: Context, e: { id: string; sourceId: string | null; title: string }, page: number) {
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
        `ID встречи: ${e.sourceId}`,
        `/attendance ${e.sourceId} — отметить голосом или списком`,
        `Записаны: ${total} · из ig_bio: ${ig} · пришли: ${attended} · отменили: ${cancelled}`,
        ...(lines.length ? lines : ["На этой странице нет активных записей."]),
      ].join("\n"),
      Markup.inlineKeyboard([
        ...(page * 15 < total ? [[Markup.button.callback("Ещё участники", `cal:roster:${e.id}:${page + 1}`)]] : []),
        ...(page > 1 ? [[Markup.button.callback("← Предыдущая страница", `cal:roster:${e.id}:${page - 1}`)]] : []),
        [Markup.button.callback("К списку встреч", "cal:events:1")],
      ]),
    );
  }
  bot.command("roster", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const [, sourceId, rawPage] = ctx.message.text.trim().split(/\s+/);
    if (!sourceId) {
      await ctx.reply("/roster ID [страница]");
      return;
    }
    const page = Math.max(1, Number(rawPage || 1));
    if (!Number.isSafeInteger(page) || page > 10000) return;
    const event = await db.event.findUnique({ where: { sourceId } });
    if (!event) {
      await ctx.reply("Встреча не найдена.");
      return;
    }
    await showRoster(ctx, event, page);
  });
  bot.action(/^cal:roster:([a-z0-9]+):(\d{1,5})$/, async (ctx) => {
    await ctx.answerCbQuery();
    if (!(await allowed(ctx))) return;
    const event = await db.event.findUnique({ where: { id: ctx.match[1] } });
    if (!event?.sourceId) {
      await ctx.reply("Встреча не найдена.");
      return;
    }
    await showRoster(ctx, event, Math.max(1, Number(ctx.match[2])));
  });
  bot.command("calendar_links", async (ctx) => {
    if (!(await allowed(ctx))) return;
    const [, target, value, extra] = ctx.message.text.trim().split(/\s+/);
    const help = [
      "Канал: /calendar_links channel https://t.me/…",
      "Общий чат: /calendar_links chat https://t.me/…",
      "Чат встречи: /calendar_links ID https://t.me/…",
      "ID есть в списке встреч. Для удаления вместо ссылки укажите off.",
    ].join("\n");
    if (!target || !value || extra || (value !== "off" && !/^https:\/\/t\.me\/(?:\+|joinchat\/)?[A-Za-z0-9_-]{1,128}$/.test(value))) {
      await ctx.reply(help);
      return;
    }
    const url = value === "off" ? null : value;
    if (target === "channel" || target === "chat") {
      const data = target === "channel" ? { channelUrl: url } : { chatUrl: url };
      await db.calendarLinks.upsert({ where: { id: 1 }, create: { id: 1, ...data }, update: data });
    } else {
      const result = await db.event.updateMany({ where: { sourceId: target }, data: { meetingChatUrl: url } });
      if (!result.count) {
        await ctx.reply("Встреча не найдена. Откройте /calendar_events и проверьте её ID.");
        return;
      }
    }
    await ctx.reply(url ? "Ссылка сохранена." : "Ссылка удалена.");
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
}
