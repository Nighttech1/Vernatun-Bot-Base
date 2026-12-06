// Run only against an isolated disposable calendar_test database.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { upcomingGuestLists, registerCalendarAdmin } from "../src/modules/calendar/organizer";
import type { EnvShape } from "../src/env";
import { PrismaClient } from "@prisma/client";
import {
  changeBooking,
  refreshCalendar, sheetSnapshot, parseSnapshot,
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
    const header = "Дата,Время,Тип мероприятия,Описание,Название,Место,Ссылка,Статус,Изображение,_ID";
    const csv = rows.map(e => [e.date, e.startTime, e.kind, e.description, e.title, e.location, "", "", "", e.id].join(","));
    return new Response([header, ...csv].join("\n"));

  };
  try {
    const header = "Дата,Время,Тип мероприятия,Описание,Название,Место,Ссылка,Статус,Изображение,_ID";
    const parse = (lines: string[]) => parseSnapshot(sheetSnapshot([",,,,,,,,,", header, ...lines].join("\r\n"), new Date().toISOString())).events;
    const compact = sheetSnapshot(
      "Дата,Время,Тип мероприятия,Описание,Место,Ссылка на чат,_ID\n12.12.26,18-00,Волейбол,Играем,Зал,https://t.me/+meeting,match",
      new Date().toISOString(),
    ).events[0];
    assert.equal(compact.title, "Волейбол");
    assert.equal(compact.chatUrl, "https://t.me/+meeting");
    assert.equal(compact.description, "Играем");
    assert.equal(compact.image, undefined);
    const transitional = sheetSnapshot(
      header + ",Ссылка на чат\n12.12.26,18-00,Волейбол,Играем,Старая тема,Зал,https://example.com,,https://example.com/cover,match,https://t.me/+meeting",
      new Date().toISOString(),
    ).events[0];
    assert.deepEqual(transitional, compact);
    const priced = sheetSnapshot(
      'Дата,Время,Тип мероприятия,Описание,Место,Ссылка на чат,Стоимость,_ID\n12.12.26,18-00,Волейбол,Играем,Зал,https://t.me/+meeting,"4,5 ₽/мин",match',
      new Date().toISOString(),
    ).events[0];
    assert.equal(priced.id, "match");
    assert.equal(priced.chatUrl, "https://t.me/+meeting");
    assert.deepEqual(priced.price, { amount: 450, perMinute: true });
    const compactHeader = "Дата,Время,Тип мероприятия,Описание,Место,Ссылка на чат,Стоимость,_ID";
    const volleyballSlot = sheetSnapshot(
      compactHeader + "\n19.12.26,18-00,Воллейбол,,,,400 ₽,",
      new Date().toISOString(),
    ).events[0].id;
    const withCopiedId = parseSnapshot(sheetSnapshot([
      compactHeader,
      "19.12.26,18-00,Танцы,Армянская дискотека,,,400 рублей," + volleyballSlot,
      "19.12.26,18-00,Воллейбол,,,,400 ₽," + volleyballSlot,
    ].join("\n"), new Date().toISOString())).events;
    assert.notEqual(withCopiedId.find(row => row.kind === "dance")?.id, volleyballSlot);
    assert.equal(withCopiedId.find(row => row.kind === "volleyball")?.id, volleyballSlot);
    assert.deepEqual(withCopiedId.find(row => row.kind === "dance")?.price, { amount: 40000, perMinute: false });
    const image = Buffer.from([0, 1, 2, 255]);
    const photo = { formatSlug: "conversation", telegramFileKey: seed, image };
    assert.equal((await db.meetingFormatPhoto.createMany({ data: [photo, photo], skipDuplicates: true })).count, 1);
    await db.meetingFormatPhoto.create({ data: { ...photo, formatSlug: "dance" } });
    const conversationPhotos = await db.meetingFormatPhoto.findMany({ where: { formatSlug: "conversation", telegramFileKey: seed } });
    assert.equal(conversationPhotos.length, 1);
    assert.deepEqual(conversationPhotos[0]?.image, image);
    await db.meetingFormatPhoto.deleteMany({ where: { telegramFileKey: seed } });
    const first = parse(["28.11.26,18-00,Воллейбол,,,,,,,"])[0];
    const edited = parse(['28.11.26,18:00,Воллейбол,"Описание, с запятой\nи новой строкой",Матч,Зал,https://example.com,,,,'])[0];
    assert.equal(first.kind, "volleyball");
    assert.equal(first.id, edited.id);
    assert.equal(edited.title, "Матч");
    assert.ok(edited.description.includes("\nи новой строкой"));
    assert.equal(parse(["28.11.26,18-00,Воллейбол,,,,,Черновик,,"]).length, 0);
    assert.equal((await refreshCalendar(db, true, transport)).stale, false);
    const alternate = (url: Parameters<typeof fetch>[0]) =>
      String(url).includes("/gviz/tq") ? transport() : Promise.resolve(new Response("", { status: 503 }));
    assert.equal((await refreshCalendar(db, true, alternate)).stale, false);
    const emptyAlternate = async (url: Parameters<typeof fetch>[0]) =>
      String(url).includes("/gviz/tq") ? new Response(header) : new Response("", { status: 503 });
    assert.equal((await refreshCalendar(db, true, emptyAlternate)).stale, true);
    assert.equal((await db.event.findUniqueOrThrow({ where: { sourceId: seed } })).status, "published");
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
      action: () => {},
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
    const laterId = randomUUID();
    rows.push({ ...fixture, id: laterId, title: "Субботний волейбол", startTime: "23:00" });
    await refreshCalendar(db, true, transport);
    const later = await db.event.findUniqueOrThrow({ where: { sourceId: laterId } });
    assert.match((await upcomingGuestLists(db)).join("\n"), /Субботний волейбол\nЗаписаны: 0/);
    await changeBooking(db, later.id, other.id, "book", "ig_bio");
    let guests = (await upcomingGuestLists(db)).join("\n");
    assert.match(guests, /Тестовая встреча/);
    assert.ok(guests.includes(String(winner.tgId)));
    assert.ok(guests.includes("Субботний волейбол\nЗаписаны: 1\n1. " + other.tgId));
    await changeBooking(db, later.id, other.id, "cancel", "telegram");
    guests = (await upcomingGuestLists(db)).join("\n");
    assert.match(guests, /Субботний волейбол\nЗаписаны: 0/);
    await assert.rejects(
      changeBooking(db, later.id, winner.id, "book", "telegram", false, "miniapp"),
      /подтвердите перевод/,
    );
    const miniAppBooking = { userId_eventId: { userId: winner.id, eventId: later.id } };
    assert.equal(await db.booking.findUnique({ where: miniAppBooking }), null);
    assert.equal(await changeBooking(db, later.id, winner.id, "book", "telegram", true, "miniapp"), true);
    assert.ok((await upcomingGuestLists(db)).join("\n").includes(
      "Субботний волейбол\nЗаписаны: 1\n1. " + winner.tgId,
    ));
    await changeBooking(db, later.id, winner.id, "cancel", "telegram");
    await db.event.update({ where: { id: later.id }, data: { feeMode: "venue_minute", price: 450 } });
    assert.equal(await changeBooking(db, later.id, winner.id, "book", "telegram", false, "miniapp"), true);
    await changeBooking(db, later.id, winner.id, "cancel", "telegram");
    ctx.message.text = `/calendar_links ${laterId} https://t.me/+example`;
    await commands.get("calendar_links")!(ctx);
    assert.equal((await db.event.findUniqueOrThrow({ where: { id: later.id } })).meetingChatUrl, "https://t.me/+example");
    await refreshCalendar(db, true, transport);
    assert.equal((await db.event.findUniqueOrThrow({ where: { id: later.id } })).meetingChatUrl, "https://t.me/+example");
    ctx.message.text = `/calendar_links ${laterId} off`;
    await commands.get("calendar_links")!(ctx);
    assert.equal((await db.event.findUniqueOrThrow({ where: { id: later.id } })).meetingChatUrl, null);
    failed = true;
    assert.equal((await refreshCalendar(db, true, transport)).stale, true);
    assert.equal(
      (await db.event.findUniqueOrThrow({ where: { id: e.id } })).status,
      "published",
    );
    failed = false;
    assert.equal((await refreshCalendar(db, true, transport)).stale, false);
    // A normal calendar read must apply a deletion once the short freshness
    // window expires, and concurrent views should share the same Sheets read.
    rows = [];
    await db.calendarSync.update({
      where: { id: 1 },
      data: { updatedAt: new Date(Date.now() - 4500) },
    });
    let reads = 0;
    const withdrawn = async () => {
      reads++;
      await new Promise(resolve => setTimeout(resolve, 50));
      return transport();
    };
    const refreshed = await Promise.all([
      refreshCalendar(db, false, withdrawn),
      refreshCalendar(db, false, withdrawn),
    ]);
    assert.equal(reads, 1);
    assert.ok(refreshed.every(result => !result.stale));
    assert.equal(
      (await db.event.findUniqueOrThrow({ where: { id: e.id } })).status,
      "cancelled",
    );
    await assert.rejects(
      changeBooking(db, e.id, other.id, "book", "telegram"),
      /закрыта/,
    );
    // A copied UUID placed above its original must keep existing guests on the original.
    rows = [{ ...fixture, startTime: "18:30", location: "Новый адрес" }];
    assert.equal((await refreshCalendar(db, true, transport)).stale, false);
    const original = rows[0];
    rows = [{ ...fixture, kind: "dance", title: "Танцы", startTime: "17:00" }, original, original];
    assert.equal((await refreshCalendar(db, true, transport)).stale, false);
    const copiedEvents = await db.event.findMany({
      where: { status: "published" }, include: { bookings: { where: { status: "confirmed" } } },
    });
    assert.equal(copiedEvents.length, 2);
    assert.deepEqual(copiedEvents.find(row => row.sourceId === seed)?.bookings.map(b => b.userId), [winner.id]);
    assert.equal(copiedEvents.find(row => row.sourceId !== seed)?.bookings.length, 0);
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
