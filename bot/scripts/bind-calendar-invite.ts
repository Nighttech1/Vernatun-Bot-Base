// One-time reconciliation of an existing, explicitly identified invitation; pause its bot consumer first.
import { randomUUID } from "node:crypto";
import { prisma } from "../src/db.js";
import { listAllBroadcastResponseRows } from "../src/modules/broadcaster/broadcastStatsCsv.js";
import { listInviteBroadcastHistory } from "../src/modules/broadcaster/latestInviteBroadcast.js";
import { refreshCalendar } from "../src/modules/calendar/service.js";

async function main() {
  const [sourceId, broadcastId, mode] = process.argv.slice(2);
  if (!sourceId || !broadcastId || !["--preview", "--apply"].includes(mode))
    throw Error("Expected: sourceId broadcastId --preview|--apply");
  const item = (await listInviteBroadcastHistory()).find(
    (row) => row.broadcastId === broadcastId,
  );
  if (!item || item.audienceMode !== "all")
    throw Error("Real invitation with known audience required");
  const snapshot = await refreshCalendar(prisma, true);
  if (snapshot.stale) throw Error("No fresh calendar snapshot");
  const rows = (await listAllBroadcastResponseRows()).filter(
    (r) =>
      r.broadcastId === broadcastId &&
      r.response === "yes" &&
      (!item.requiresPayment || r.paymentConfirmed),
  );
  await prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM events WHERE source_id = ${sourceId} FOR UPDATE`;
      const event = await tx.event.findUniqueOrThrow({ where: { sourceId } });
      if (event.broadcastId === broadcastId) {
        console.log("Already bound");
        return;
      }
      const day = new Date(event.startAt.getTime() + 10800000)
        .toISOString()
        .slice(0, 10);
      if (
        event.broadcastId ||
        event.status !== "published" ||
        event.startAt <= new Date() ||
        day !== item.meetingDateYmd
      )
        throw Error(
          "Invitation and open event must refer to the same Moscow day",
        );
      const existing = await tx.booking.findMany({
        where: { eventId: event.id },
        include: { user: { select: { tgId: true } } },
      });
      const additions = rows.filter(
        (row) =>
          !existing.some(
            (b) =>
              b.user.tgId === BigInt(row.userId) &&
              (b.status === "confirmed" ||
                b.updatedAt >= new Date(row.respondedAt)),
          ),
      );
      const count =
        existing.filter((b) => b.status === "confirmed").length +
        additions.length;
      if (event.maxCapacity !== null && count > event.maxCapacity)
        throw Error(
          "Existing confirmations exceed capacity; organizer reconciliation required",
        );
      console.log({
        sourceId,
        broadcastId,
        title: event.title,
        day,
        requiresPayment: item.requiresPayment,
        additions: additions.length,
        total: count,
        mode,
      });
      if (mode !== "--apply") return;
      for (const row of additions) {
        const tgId = BigInt(row.userId);
        const user = await tx.user.upsert({
          where: { tgId },
          update: {},
          create: { tgId },
        });
        const fields = {
          status: "confirmed" as const,
          cancelledAt: null,
          channel: "bot",
          reservedAt: new Date(row.respondedAt),
        };
        await tx.booking.upsert({
          where: { userId_eventId: { userId: user.id, eventId: event.id } },
          update: fields,
          create: {
            ...fields,
            eventId: event.id,
            userId: user.id,
            ticketCode: randomUUID(),
          },
        });
        await tx.registrationAction.create({ data: { eventId: event.id, action: "book", channel: "bot", createdAt: fields.reservedAt } });
      }
      await tx.event.update({
        where: { id: event.id },
        data: {
          broadcastId,
          ...(item.requiresPayment
            ? { feeMode: "transfer", price: 40000 }
            : {}),
        },
      });
    },
    { timeout: 60000 },
  );
}
main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
