// Shared by the private bot and the Mini App. Only the public calendar projection is read.
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

const FEED = "https://vernatunspeakclub.com/api/lounge/calendar";
const kinds: Record<string, [string, string]> = {
  talk: ["conversation", "Разговорный клуб"],
  dance: ["dance", "Танцы"],
  volleyball: ["volleyball", "Волейбол"],
  tablegames: ["tablegames", "Настольные игры"],
};

type FeedEvent = {
  id: string;
  date: string;
  startTime: string;
  endTime: string;
  title: string;
  kind: string;
  location: string;
  description: string;
  timezone: string;
  image?: string;
};
type Snapshot = { revision: string; updatedAt: string; events: FeedEvent[] };
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function parseSnapshot(raw: unknown): Snapshot {
  const data = raw as Snapshot & {
    ok: boolean;
    source: string;
    timezone: string;
  };
  const stamp = Date.parse(data?.updatedAt);
  if (
    !data?.ok ||
    data.source !== "google_sheets" ||
    data.timezone !== "Europe/Moscow" ||
    !/^[a-f0-9]{64}$/.test(data.revision) ||
    !Number.isFinite(stamp) ||
    stamp > Date.now() + 30000 ||
    stamp < Date.now() - 240000 ||
    !Array.isArray(data.events) ||
    data.events.length > 500
  )
    throw new Error("Invalid calendar feed");
  const seen = new Set<string>();
  for (const e of data.events) {
    if (
      !e ||
      typeof e.id !== "string" ||
      !/^[\w-]{1,80}$/.test(e.id) ||
      seen.has(e.id) ||
      typeof e.title !== "string" ||
      !e.title.trim() ||
      typeof e.kind !== "string" ||
      !e.kind.trim() ||
      typeof e.description !== "string" ||
      typeof e.location !== "string" ||
      e.timezone !== data.timezone ||
      !dayPattern.test(e.date) ||
      new Date(e.date).toISOString().slice(0, 10) !== e.date ||
      !clockPattern.test(e.startTime) ||
      (e.endTime && (!clockPattern.test(e.endTime) || e.endTime < e.startTime))
    )
      throw new Error("Invalid calendar row");
    seen.add(e.id);
  }
  return data;
}

function coverUrl(value?: string) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = value.startsWith("/images/")
      ? new URL(value, FEED)
      : new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export async function refreshCalendar(
  db: PrismaClient,
  force = false,
  transport = fetch,
) {
  const last = await db.calendarSync.findUnique({ where: { id: 1 } });
  if (!force && last && Date.now() - last.updatedAt.getTime() < 60000)
    return { updatedAt: last.updatedAt, stale: false };
  try {
    const res = await transport(FEED, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error("Calendar unavailable");
    const snap = parseSnapshot(await res.json());
    const stamp = new Date(snap.updatedAt);
    const revision = "covers-v1:" + snap.revision;
    const updatedAt = await db.$transaction(
      async (tx) => {
        // Serialize full snapshots, including the first empty one, across all instances.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(72861301)`;
        const current = await tx.calendarSync.findUnique({ where: { id: 1 } });
        if (current && current.updatedAt >= stamp) return current.updatedAt;
        if (current?.revision !== revision) {
          for (const e of snap.events) {
            const [slug, title] = Object.hasOwn(kinds, e.kind)
              ? kinds[e.kind]!
              : [
                  "sheet-" +
                    createHash("sha256")
                      .update(e.kind)
                      .digest("hex")
                      .slice(0, 20),
                  e.kind,
                ];
            const department = await tx.department.upsert({
              where: { slug },
              create: { slug, title, icon: "" },
              update: {},
            });
            const fields = {
              title: e.title,
              description: e.description,
              coverImageUrl: coverUrl(e.image),
              departmentId: department.id,
              location: e.location,
              startAt: new Date(e.date + "T" + e.startTime + ":00+03:00"),
              endAt: e.endTime
                ? new Date(e.date + "T" + e.endTime + ":00+03:00")
                : null,
              status: "published" as const,
            };
            await tx.event.upsert({
              where: { sourceId: e.id },
              create: {
                ...fields,
                sourceId: e.id,
                price: null,
                maxCapacity: null,
              },
              update: fields,
            });
          }
          await tx.event.updateMany({
            where: {
              sourceId: { not: null, notIn: snap.events.map((e) => e.id) },
              status: "published",
            },
            data: { status: "cancelled" },
          });
        }
        await tx.calendarSync.upsert({
          where: { id: 1 },
          create: { id: 1, revision, updatedAt: stamp },
          update: { revision, updatedAt: stamp },
        });
        return stamp;
      },
      { timeout: 30000 },
    );
    return { updatedAt, stale: false };
  } catch {
    return { updatedAt: last?.updatedAt ?? null, stale: true };
  }
}

export class BookingError extends Error {}

export async function changeBooking(
  db: PrismaClient,
  eventId: string,
  userId: string,
  action: "book" | "cancel",
  channel: string,
  paymentAcknowledged = false,
) {
  return db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM events WHERE id = ${eventId} FOR UPDATE`;
    const event = await tx.event.findUnique({ where: { id: eventId } });
    if (
      !event?.sourceId ||
      event.status !== "published" ||
      event.bookingClosed ||
      event.startAt <= new Date()
    )
      throw new BookingError("Запись на встречу закрыта.");
    const where = { userId_eventId: { userId, eventId } };
    const existing = await tx.booking.findUnique({ where });
    if (action === "cancel") {
      if (existing?.attendedAt)
        throw new BookingError("Организатор уже отметил ваше посещение.");
      if (existing && existing.status !== "cancelled") {
        await tx.booking.update({
          where,
          data: { status: "cancelled", cancelledAt: new Date() },
        });
        await tx.registrationAction.create({ data: { eventId, action: "cancel", channel } });
      }
      return false;
    }
    if (existing?.status === "confirmed") return true;
    if (event.feeMode === "transfer" && !paymentAcknowledged)
      throw new BookingError(
        "Для записи подтвердите перевод по правилам встречи.",
      );
    const count = await tx.booking.count({
      where: { eventId, status: "confirmed" },
    });
    if (event.maxCapacity !== null && count >= event.maxCapacity)
      throw new BookingError("Все места заняты.");
    const fields = {
      status: "confirmed" as const,
      cancelledAt: null,
      attendedAt: null,
      reservedAt: new Date(),
      channel,
    };
    await tx.booking.upsert({
      where,
      update: fields,
      create: { userId, eventId, ticketCode: randomUUID(), ...fields },
    });
    await tx.registrationAction.create({ data: { eventId, action: "book", channel } });
    return true;
  });
}
