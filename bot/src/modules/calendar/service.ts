// Shared by the private bot and the Mini App. Both read the same schedule tab.
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";


const scheduleSheet = "https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/export?format=csv&gid=711315998";
// This Google Sheets CSV endpoint serves the same tab without the export download redirect.
const directScheduleCsv = "https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/gviz/tq?tqx=out:csv&gid=711315998&range=A2:K&headers=1";
const legacyHeaders = ["Дата", "Время", "Тип мероприятия", "Описание", "Название", "Место", "Ссылка", "Статус", "Изображение", "_ID"];
const scheduleHeaders = ["Дата", "Время", "Тип мероприятия", "Описание", "Место"];
const sheetKinds = new Map([
  ["разговорный клуб", "talk"], ["разговорный", "talk"], ["танцы", "dance"],
  ["волейбол", "volleyball"], ["воллейбол", "volleyball"], ["настольные игры", "tablegames"],
]);

function slotId(date: string, start: string, kind: string) {
  return "slot-" + createHash("sha256").update([date, start, kind].join("|")).digest("hex").slice(0, 24);
}

// Sheets quotes descriptions containing commas, quotes and paragraph breaks.
function csvRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (ch === '"') {
      if (quoted && csv[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (!quoted && ch === ",") {
      row.push(cell.trim()); cell = "";
    } else if (!quoted && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && csv[i + 1] === "\n") i++;
      row.push(cell.trim()); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (quoted) throw Error("Incomplete schedule CSV");
  if (cell || row.length) rows.push([...row, cell.trim()]);
  return rows;
}

function parsePrice(value = "") {
  if (/^бесплатно$/iu.test(value)) return { amount: 0, perMinute: false };
  const match = /^([0-9][0-9 \u00a0\u202f]*)(?:[.,]([0-9]{1,2}))?\s*(?:₽|руб(?:\.|л(?:ь|я|ей))?)?\s*(?:(\/|в)\s*мин(?:\.|уту)?)?$/iu.exec(value);
  if (!match) return undefined;
  const amount = Number(match[1].replace(/\s/g, "")) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(amount) || amount > 2_147_483_647) return undefined;
  return { amount, perMinute: Boolean(match[3]) };
}

function readSheetSnapshot(csv: string, updatedAt: string) {
  if (Buffer.byteLength(csv) > 2_000_000) throw Error("Schedule too large");
  const rows = csvRows(csv.replace(/^\uFEFF/, ""));
  if (rows[0]?.every(cell => !cell)) rows.shift();
  const header = rows.shift();
  const legacy = legacyHeaders.every((name, i) => header?.[i] === name);
  const idColumn = header?.indexOf("_ID") ?? -1;
  const chatColumn = header?.indexOf("Ссылка на чат") ?? -1;
  const priceColumn = header?.indexOf("Стоимость") ?? -1;
  const compact = chatColumn >= 5 && idColumn >= 5 && scheduleHeaders.every((name, i) => header?.[i] === name);
  if (!legacy && !compact) throw Error("Invalid schedule headers");
  const events: FeedEvent[] = [];
  for (const row of rows) {
    const [rawDate, clock, type, description] = row;
    const [title, location, url, status, image, explicitId] = compact
      ? ["", row[4], "", "", "", row[idColumn]]
      : row.slice(4, 10);
    if (!type || (status && status.toLowerCase() !== "опубликовано")) continue;
    const dateParts = /^(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})$/.exec(rawDate);
    const date = dateParts
      ? [dateParts[3].length === 2 ? "20" + dateParts[3] : dateParts[3], dateParts[2].padStart(2, "0"), dateParts[1].padStart(2, "0")].join("-")
      : rawDate;
    const timestamp = Date.parse(date + "T00:00:00Z");
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) continue;
    const time = /^([01]?\d|2[0-3])[:.-]([0-5]\d)(?::00)?(?:\s*[–—-]\s*([01]?\d|2[0-3])[:.-]([0-5]\d))?$/.exec(clock);
    if (!time) continue;
    const startTime = time[1].padStart(2, "0") + ":" + time[2];
    const endTime = time[3] ? time[3].padStart(2, "0") + ":" + time[4] : "";
    if (endTime && endTime < startTime) continue;
    const kind = sheetKinds.get(type.toLowerCase()) || type;
    const id = explicitId || slotId(date, startTime, kind);
    const details = [description, chatColumn < 0 && /^https:\/\/[^\s]+$/i.test(url || "") ? url : ""].filter(Boolean).join("\n");
    events.push({
      id, date, startTime, endTime, kind, title: (chatColumn < 0 && title) || type,
      location: location || "", description: details, image: chatColumn < 0 ? image : undefined,
      chatUrl: chatColumn >= 0 ? row[chatColumn] || "" : undefined,
      ...(priceColumn >= 0 ? { price: parsePrice(row[priceColumn]) } : {}),
      timezone: "Europe/Moscow",
    });
  }
  return { ok: true, source: "google_sheets", timezone: "Europe/Moscow", updatedAt, revision: createHash("sha256").update(csv).digest("hex"), events };
}

function groupSheetRows(events: FeedEvent[]) {
  const groups = new Map<string, FeedEvent[]>();
  for (const event of events) {
    const group = groups.get(event.id);
    if (group) group.push(event);
    else groups.set(event.id, [event]);
  }
  return groups;
}

type SlotOwner = { sourceId: string | null; startAt: Date; title: string };

function uniqueSheetEvents(groups: Map<string, FeedEvent[]>, owners: SlotOwner[] = []) {
  const ownerById = new Map(owners.map((owner) => [owner.sourceId, owner]));
  const usedIds = new Set(groups.keys());
  const result: FeedEvent[] = [];
  for (const [id, group] of groups) {
    const slot = (row: FeedEvent) => slotId(row.date, row.startTime, row.kind);
    const owner = ownerById.get(id);
    const original = group.find((row) => owner?.title === row.title &&
      owner.startAt.getTime() === Date.parse(row.date + "T" + row.startTime + ":00+03:00"))
      ?? group.find((row) => slot(row) === id)
      ?? group[0];
    result.push(original);
    const slots = new Set([slot(original)]);
    for (const row of group) {
      const slotKey = slot(row);
      // An unchanged pasted row represents the same event until its slot changes.
      if (slots.has(slotKey)) continue;
      slots.add(slotKey);
      let newId = slotKey;
      while (usedIds.has(newId)) {
        newId = "copy-" + createHash("sha256").update(id + "|" + newId).digest("hex").slice(0, 24);
      }
      usedIds.add(newId);
      result.push({ ...row, id: newId });
    }
  }
  return result;
}

export function sheetSnapshot(csv: string, updatedAt: string) {
  const snapshot = readSheetSnapshot(csv, updatedAt);
  return { ...snapshot, events: uniqueSheetEvents(groupSheetRows(snapshot.events)) };
}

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
  chatUrl?: string;
  price?: { amount: number; perMinute: boolean };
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
    if (e && seen.has(e.id)) throw new Error("duplicate_schedule_id");
    if (
      !e ||
      typeof e.id !== "string" ||
      !/^[\w-]{1,80}$/.test(e.id) ||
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
      ? new URL(value, "https://vernatunspeakclub.com")
      : new URL(value);
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const calendarFreshMs = 4000;
const calendarRetryMs = 5000;
type CalendarRefresh = { updatedAt: Date | null; stale: boolean };
const refreshes = new WeakMap<PrismaClient, Promise<CalendarRefresh>>();
const lastFailure = new WeakMap<PrismaClient, number>();

export async function refreshCalendar(
  db: PrismaClient,
  force = false,
  transport = fetch,
): Promise<CalendarRefresh> {
  const last = await db.calendarSync.findUnique({ where: { id: 1 } });
  const pending = refreshes.get(db);
  if (pending) return pending;
  const now = Date.now();
  if (!force && last && now - last.updatedAt.getTime() < calendarFreshMs)
    return { updatedAt: last.updatedAt, stale: false };
  if (!force && now - (lastFailure.get(db) ?? -Infinity) < calendarRetryMs)
    return { updatedAt: last?.updatedAt ?? null, stale: true };
  const refresh = readCalendar(db, last?.updatedAt ?? null, transport);
  refreshes.set(db, refresh);
  try {
    const result = await refresh;
    if (result.stale) lastFailure.set(db, Date.now());
    else lastFailure.delete(db);
    return result;
  } finally {
    refreshes.delete(db);
  }
}

async function readCalendar(
  db: PrismaClient,
  lastUpdatedAt: Date | null,
  transport: typeof fetch,
): Promise<CalendarRefresh> {
  try {
    const requestedAt = new Date().toISOString();
    let snap: Snapshot | undefined;
    for (const url of [scheduleSheet, directScheduleCsv]) {
      try {
        const options = { cache: "no-store" as const, signal: AbortSignal.timeout(9000) };
        const res = await transport(url, options);
        if (!res.ok) throw Error("http_" + res.status);
        const source = readSheetSnapshot(await res.text(), requestedAt);
        const groups = groupSheetRows(source.events);
        const copiedIds = [...groups].filter(([, rows]) => rows.length > 1).map(([id]) => id);
        const owners = copiedIds.length ? await db.event.findMany({
          where: { sourceId: { in: copiedIds } },
          select: { sourceId: true, startAt: true, title: true },
        }) : [];
        const candidate = parseSnapshot({ ...source, events: uniqueSheetEvents(groups, owners) });
        // A secondary export must not cancel every existing booking due to an empty response.
        if (url === directScheduleCsv && !candidate.events.length) throw Error("empty_secondary");
        snap = candidate;
        break;
      } catch (error) {
        // Log only the class of failure. Do not log sheet contents or URLs.
        const code = error instanceof Error && /^(?:http_[0-9]{3}|duplicate_schedule_id)$/.test(error.message) ? error.message : error instanceof Error ? error.name : "error";
        console.warn("[calendar] CSV " + (url === scheduleSheet ? "export" : "direct") + ": " + code);
      }
    }
    if (!snap) throw Error("calendar_source_unavailable");
    const snapshot = snap;
    const stamp = new Date(snapshot.updatedAt);
    const revision = "schedule-v5:" + snapshot.revision;
    const updatedAt = await db.$transaction(
      async (tx) => {
        // Serialize full snapshots, including the first empty one, across all instances.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(72861301)`;
        const current = await tx.calendarSync.findUnique({ where: { id: 1 } });
        if (current && current.updatedAt >= stamp) return current.updatedAt;
        if (current?.revision !== revision) {
          const sourceIds = new Set(snapshot.events.map(e => e.id));
          for (const e of snapshot.events) {
            // Adding a permanent _ID to an existing time slot must retain its bookings.
            const previousId = slotId(e.date, e.startTime, e.kind);
            if (previousId !== e.id && !sourceIds.has(previousId)) {
              const existing = await tx.event.findUnique({ where: { sourceId: e.id }, select: { id: true } });
              if (!existing) await tx.event.updateMany({
                where: { sourceId: previousId, status: "published" }, data: { sourceId: e.id },
              });
            }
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
            const feeMode = e.price
              ? (await tx.event.findUnique({ where: { sourceId: e.id }, select: { feeMode: true } }))?.feeMode
              : undefined;
            const priceFields = e.price
              ? {
                  price: e.price.amount,
                  feeMode: e.price.perMinute
                    ? "venue_minute"
                    : feeMode === "transfer" || feeMode === "venue" ? feeMode : null,
                }
              : {};
            const fields = {
              title: e.title,
              description: e.description,
              coverImageUrl: coverUrl(e.image),
              ...(e.chatUrl !== undefined ? { meetingChatUrl: coverUrl(e.chatUrl) } : {}),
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
                ...priceFields,
                maxCapacity: null,
              },
              update: { ...fields, ...priceFields },
            });
          }
          await tx.event.updateMany({
            where: {
              sourceId: { not: null, notIn: snapshot.events.map((e) => e.id) },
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
  } catch (error) {
    console.warn("[calendar] Refresh failed:", error instanceof Error ? error.name : "error",
      error && typeof error === "object" && "code" in error && /^P[0-9]{4}$/.test(String(error.code)) ? error.code : "");
    return { updatedAt: lastUpdatedAt, stale: true };
  }
}

export class BookingError extends Error {}

export function needsMiniAppTransfer(event: { feeMode: string | null; price: number | null }) {
  return event.feeMode !== "venue_minute" && event.price !== 0;
}

export async function changeBooking(
  db: PrismaClient,
  eventId: string,
  userId: string,
  action: "book" | "cancel",
  channel: string,
  paymentAcknowledged = false,
  surface: "bot" | "miniapp" = "bot",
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
    const transferRequired = surface === "miniapp" ? needsMiniAppTransfer(event) : event.feeMode === "transfer";
    if (transferRequired && !paymentAcknowledged)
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
