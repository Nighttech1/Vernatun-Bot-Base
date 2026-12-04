import { createHash } from "node:crypto";
import { meetingFormatDescription } from "../../../../../bot/src/modules/calendar/meetingFormats";
import { prisma } from "@/lib/db";
import { refreshCalendar } from "@/lib/events/calendar";
import { requireAuth } from "@/lib/telegram/require-auth";
import { apiError } from "@/lib/api/api-error";
import {
  INVITE_MEETING_ENTRY_FEE_RUB,
  INVITE_PAYMENT_INSTRUCTIONS_TEXT,
} from "../../../../../bot/src/modules/broadcaster/registerBroadcaster.constants";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth) return apiError("UNAUTHORIZED", "Откройте афишу в Telegram.");
  const channel = auth.initData.startParam === "ig_bio" ? "ig_bio" : "telegram";
  // One verified launch even when the client refreshes, reorders URL fields or retries.
  const signature = new URLSearchParams(
    request.headers.get("authorization")!.slice(4),
  ).get("hash")!;
  const key = createHash("sha256").update(signature).digest("hex");
  await prisma.calendarVisit.createMany({
    data: [{ key, channel }],
    skipDuplicates: true,
  });
  const sync = await refreshCalendar(prisma);
  if (!sync.updatedAt)
    return Response.json(
      { message: "Расписание временно недоступно." },
      { status: 503 },
    );
  const mine = { userId: auth.user.id, status: "confirmed" as const };
  const now = new Date();
  const moscow = new Date(now.getTime() + 3 * 3600000);
  const monthStart = new Date(Date.UTC(moscow.getUTCFullYear(), moscow.getUTCMonth(), 1) - 3 * 3600000);
  const [rows, links] = await Promise.all([
    prisma.event.findMany({
      where: {
        sourceId: { not: null },
        OR: [
          { startAt: { gte: monthStart }, status: { in: ["published", "completed"] } },
          { bookings: { some: mine } },
        ],
      },
      include: {
        department: true,
        bookings: { where: mine, select: { id: true } },
        _count: { select: { bookings: { where: { status: "confirmed" } } } },
      },
      orderBy: [{ startAt: "asc" }, { id: "asc" }],
    }),
    prisma.calendarLinks.findUnique({
      where: { id: 1 },
      select: { channelUrl: true, chatUrl: true },
    }),
  ]);
  const photos = await prisma.meetingFormatPhoto.findMany({
    where: { formatSlug: { in: [...new Set(rows.map((e) => e.department.slug))] } },
    select: { id: true, formatSlug: true },
    orderBy: [{ createdAt: "desc" }, { id: "asc" }],
  });
  const galleries: Record<string, string[]> = {};
  for (const { formatSlug, id } of photos) (galleries[formatSlug] ??= []).push(id);

  return Response.json(
    {
      ...sync,
      galleries,
      now,
      links,
      events: rows.map((e) => ({
        id: e.id,
        title: e.title,
        kind: e.department.title,
        kindSlug: e.department.slug,
        cover: e.coverImageUrl,
        fee:
          e.feeMode === "transfer"
            ? `${INVITE_MEETING_ENTRY_FEE_RUB} ₽ · предоплата`
            : e.price === null
              ? e.feeMode === "venue"
                ? "По тарифу площадки"
                : "Стоимость уточняется"
              : e.price === 0
                ? "Бесплатно"
                : `${e.price / 100} ₽`,
        startAt: e.startAt,
        endAt: e.endAt,
        location: e.location,
        description: meetingFormatDescription(e.department.slug, e.description),
        status: e.status,
        closed: e.bookingClosed,
        booked: e.bookings.length > 0,
        chatUrl: e.bookings.length > 0 && e.status !== "cancelled" ? e.meetingChatUrl : null,
        remaining:
          e.maxCapacity === null
            ? null
            : Math.max(0, e.maxCapacity - e._count.bookings),
        terms:
          e.feeMode === "transfer"
            ? INVITE_PAYMENT_INSTRUCTIONS_TEXT
            : e.feeMode === "venue"
              ? "Оплата площадке" +
                (e.price ? " · " + e.price / 100 + " ₽" : "")
              : e.price === null
                ? "Стоимость уточняется"
                : e.price === 0
                  ? "Бесплатно"
                  : e.price / 100 + " ₽",
        transfer: e.feeMode === "transfer",
      })),
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
