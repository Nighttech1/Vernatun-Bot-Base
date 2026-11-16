import { apiError } from "@/lib/api/api-error";
import { listPublishedEvents } from "@/lib/events/queries";
import { requireAuth } from "@/lib/telegram/require-auth";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth) {
    return apiError("UNAUTHORIZED", "Требуется авторизация Telegram");
  }

  const { searchParams } = new URL(request.url);
  const department = searchParams.get("department");
  const fromRaw = searchParams.get("from");
  const toRaw = searchParams.get("to");
  const status = searchParams.get("status") ?? "published";

  if (status !== "published") {
    return apiError("VALIDATION_ERROR", "Поддерживается только status=published");
  }

  const from = fromRaw ? new Date(fromRaw) : null;
  const to = toRaw ? new Date(toRaw) : null;
  if (fromRaw && Number.isNaN(from?.getTime())) {
    return apiError("VALIDATION_ERROR", "Некорректный параметр from");
  }
  if (toRaw && Number.isNaN(to?.getTime())) {
    return apiError("VALIDATION_ERROR", "Некорректный параметр to");
  }

  const events = await listPublishedEvents({
    departmentSlug: department,
    from,
    to,
  });

  return Response.json({ events });
}
