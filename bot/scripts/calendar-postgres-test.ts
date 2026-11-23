// Run only against an isolated disposable calendar_test database.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { registerCalendarAdmin } from "../src/modules/calendar/organizer";
import type { EnvShape } from "../src/env";
import { PrismaClient } from "@prisma/client";
import {
  changeBooking,
  refreshCalendar,
} from "../src/modules/calendar/service";

async function run() {
  const url = new URL(process.env.DATABASE_URL || "");
  assert(
    ["localhost", "127.0.0.1"].includes(url.hostname) &&
      url.pathname === "/calendar_test",
  );
  const db = new PrismaClient();
  const seed = randomUUID();
  const day = new Date(Date.now() + 86400000 * 30).toISOString().slice(0, 10);
  const fixture = {
    id: seed,
    title: "Тестовая встреча",
    kind: "talk",
    date: day,
    startTime: "20:00",
    endTime: "",
    location: "Первый адрес",
    description: "",
    timezone: "Europe/Moscow",
  };
  let rows = [fixture],
    failed = false;
  const transport = async () => {
    if (failed) throw Error("Source unavailable");
    return Response.json({
      ok: true,
      source: "google_sheets",
      timezone: "Europe/Moscow",
      updatedAt: new Date().toISOString(),
      revision: createHash("sha256").update(JSON.stringify(rows)).digest("hex"),
      events: rows,
    });
  };
  try {
    assert.equal((await refreshCalendar(db, true, transport)).stale, false);
    const e = await db.event.update({
      where: { sourceId: seed },
      data: { maxCapacity: 1 },
    });
    const users = await Promise.all(
      [1, 2].map((n) =>
        db.user.create({ data: { tgId: BigInt(Date.now() * 10 + n) } }),
      ),
    );
    const race = await Promise.allSettled(
      users.map((u) => changeBooking(db, e.id, u.id, "book", "telegram")),
    );
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    const winner = users[race.findIndex((r) => r.status === "fulfilled")],
      other = users.find((u) => u.id !== winner.id)!;
    await changeBooking(db, e.id, winner.id, "book", "bot");
    assert.equal(await db.booking.count({ where: { eventId: e.id } }), 1);
    await changeBooking(db, e.id, other.id, "cancel", "telegram");
    assert.equal(
      await db.booking.count({ where: { eventId: e.id, status: "confirmed" } }),
      1,
    );
    await changeBooking(db, e.id, winner.id, "cancel", "telegram");
    await changeBooking(db, e.id, other.id, "book", "ig_bio");
    await changeBooking(db, e.id, other.id, "cancel", "telegram");
    await changeBooking(db, e.id, winner.id, "book", "telegram");
    const before = Date.now();
    rows = [{ ...fixture, startTime: "18:30", location: "Новый адрес" }];
    await refreshCalendar(db, true, transport);
    const moved = await db.event.findUniqueOrThrow({
      where: { sourceId: seed },
      include: { bookings: { where: { status: "confirmed" } } },
    });
    assert.equal(moved.id, e.id);
    assert.equal(moved.location, "Новый адрес");
    assert.equal(moved.bookings[0].userId, winner.id);
    console.log("Перенос на локальном стенде, мс:", Date.now() - before);
    const replies: string[] = [];
    type TestContext = {
      chat: { type: "private" };
      from: { id: number };
      message: { text: string };
      match: string[];
      reply(text: string): Promise<void>;
    };
    type Handler = (ctx: TestContext) => Promise<void>;
    const commands = new Map<string, Handler>();
    const testBot = {
      command: (key: string, handler: Handler) => commands.set(key, handler),
      hears: (_: RegExp, handler: Handler) =>
        commands.set("attendance", handler),
    };
    registerCalendarAdmin(
      testBot as unknown as Parameters<typeof registerCalendarAdmin>[0],
      db,
      { broadcasterAdminIds: [7799] } as EnvShape,
    );
    const ctx: TestContext = {
      chat: { type: "private" },
      from: { id: 7799 },
      message: { text: "/roster " + seed },
      match: [],
      async reply(text) {
        replies.push(text);
      },
    };
    await commands.get("roster")!(ctx);
    assert.match(replies.pop()!, /Записаны: 1/);
    await db.event.update({
      where: { id: e.id },
      data: { startAt: new Date(Date.now() + 60000) },
    });
    ctx.match = ["", moved.bookings[0].id];
    await commands.get("attendance")!(ctx);
    assert.equal(replies.pop(), "Посещение отмечено.");
    await commands.get("roster")!(ctx);
    assert.match(replies.pop()!, /пришли: 1/);
    ctx.message.text = "/calendar_stats 7";
    await commands.get("calendar_stats")!(ctx);
    const report = replies.pop()!;
    assert.match(report, /Отмечено посещений: 1/);
    assert.match(report, /Подтверждения: 3 · отмены: 2/);
    failed = true;
    assert.equal((await refreshCalendar(db, true, transport)).stale, true);
    assert.equal(
      (await db.event.findUniqueOrThrow({ where: { id: e.id } })).status,
      "published",
    );
    failed = false;
    rows = [];
    await refreshCalendar(db, true, transport);
    assert.equal(
      (await db.event.findUniqueOrThrow({ where: { id: e.id } })).status,
      "cancelled",
    );
    await assert.rejects(
      changeBooking(db, e.id, other.id, "book", "telegram"),
      /закрыта/,
    );
    console.log(
      "PASS: race, retry across channels, ownership, cancel, rebook, move, stale read, withdrawal.",
    );
  } finally {
    await db.$disconnect();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
