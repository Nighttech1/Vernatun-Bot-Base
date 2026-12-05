import { apiError } from "@/lib/api/api-error";
import { prisma } from "@/lib/db";
import {
  BookingError,
  changeBooking,
  refreshCalendar,
} from "@/lib/events/calendar";
import { requireAuth } from "@/lib/telegram/require-auth";

type Context = { params: Promise<{ id: string }> };

async function mutate(request: Request, ctx: Context) {
  const auth = await requireAuth(request);
  if (!auth) return apiError("UNAUTHORIZED", "Откройте афишу в Telegram.");
  const { id } = await ctx.params;
  const sync = await refreshCalendar(prisma, true);
  if (sync.stale)
    return Response.json(
      { message: "Не удалось проверить расписание. Попробуйте ещё раз." },
      { status: 503 },
    );
  const body =
    request.method === "POST" ? await request.json().catch(() => null) : null;
  try {
    const booked = await changeBooking(
      prisma,
      id,
      auth.user.id,
      request.method === "DELETE" ? "cancel" : "book",
      auth.initData.startParam === "ig_bio" ? "ig_bio" : "telegram",
      body?.paymentAcknowledged === true,
      "miniapp",
    );
    return Response.json({ booked });
  } catch (error) {
    if (error instanceof BookingError)
      return Response.json({ message: error.message }, { status: 409 });
    throw error;
  }
}
export { mutate as POST, mutate as DELETE };
