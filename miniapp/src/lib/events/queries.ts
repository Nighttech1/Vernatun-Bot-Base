import type { BookingStatus, Event, EventStatus } from "@prisma/client";

import { prisma } from "@/lib/db";

export type EventListItem = {
  id: string;
  title: string;
  department: { slug: string; title: string; icon: string };
  startAt: string;
  location: string;
  maxCapacity: number | null;
  bookedCount: number;
  spotsLeft: number | null;
  price: number | null;
  status: EventStatus;
  coverImageUrl: string | null;
};

export async function listPublishedEvents(options: {
  departmentSlug?: string | null;
  from?: Date | null;
  to?: Date | null;
}): Promise<EventListItem[]> {
  const events = await prisma.event.findMany({
    where: {
      status: "published",
      ...(options.departmentSlug
        ? { department: { slug: options.departmentSlug } }
        : {}),
      ...(options.from || options.to
        ? {
            startAt: {
              ...(options.from ? { gte: options.from } : {}),
              ...(options.to ? { lte: options.to } : {}),
            },
          }
        : {}),
    },
    include: {
      department: true,
      _count: {
        select: {
          bookings: {
            where: { status: "confirmed" as BookingStatus },
          },
        },
      },
    },
    orderBy: { startAt: "asc" },
  });

  return events.map((event) => toEventListItem(event));
}

export function toEventListItem(
  event: Event & {
    department: { slug: string; title: string; icon: string };
    _count: { bookings: number };
  },
): EventListItem {
  const bookedCount = event._count.bookings;
  return {
    id: event.id,
    title: event.title,
    department: {
      slug: event.department.slug,
      title: event.department.title,
      icon: event.department.icon,
    },
    startAt: event.startAt.toISOString(),
    location: event.location,
    maxCapacity: event.maxCapacity,
    bookedCount,
    spotsLeft: event.maxCapacity === null ? null : Math.max(0, event.maxCapacity - bookedCount),
    price: event.price,
    status: event.status,
    coverImageUrl: event.coverImageUrl,
  };
}

export async function getEventDetail(eventId: string, userId?: string) {
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    include: {
      department: true,
      _count: {
        select: {
          bookings: {
            where: { status: "confirmed" },
          },
        },
      },
      ...(userId
        ? {
            bookings: {
              where: { userId, status: { not: "cancelled" } },
              take: 1,
            },
          }
        : {}),
    },
  });

  if (!event || event.status !== "published") return null;

  const userBooking =
    userId && "bookings" in event && Array.isArray(event.bookings)
      ? event.bookings[0] ?? null
      : null;

  return {
    ...toEventListItem(event),
    description: event.description,
    endAt: event.endAt?.toISOString() ?? null,
    userBooking: userBooking
      ? {
          id: userBooking.id,
          status: userBooking.status,
          ticketCode: userBooking.ticketCode,
          reminderEnabled: userBooking.reminderEnabled,
        }
      : null,
  };
}
