import { apiError } from "@/lib/api/api-error";
import { getEventDetail } from "@/lib/events/queries";
import { requireAuth } from "@/lib/telegram/require-auth";

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const auth = await requireAuth(request);
  if (!auth) {
    return apiError("UNAUTHORIZED", "Требуется авторизация Telegram");
  }

  const { id } = await context.params;
  const event = await getEventDetail(id, auth.user.id);
  if (!event) {
    return apiError("NOT_FOUND", "Событие не найдено");
  }

  return Response.json({ event });
}
