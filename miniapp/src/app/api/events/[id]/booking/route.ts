import { apiError } from "@/lib/api/api-error";
import { prisma } from "@/lib/db";
import {
  BookingError,
  changeBooking,
} from "@/lib/events/calendar";
import { requireAuth } from "@/lib/telegram/require-auth";

type Context = { params: Promise<{ id: string }> };

async function mutate(request: Request, ctx: Context) {
  try {
    const auth = await requireAuth(request);
    if (!auth) return apiError("UNAUTHORIZED", "Откройте афишу в Telegram.");
    const { id } = await ctx.params;
    const body = request.method === "POST" ? await request.json().catch(() => null) : null;
    // The agenda already synchronizes the sheet. Booking checks the saved event under a row lock.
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
    console.error("[calendar] Booking request failed", error instanceof Error ? error.name : "error");
    return Response.json({ message: "Не удалось проверить запись. Попробуйте ещё раз." }, { status: 503 });
  }
}
export { mutate as POST, mutate as DELETE };
