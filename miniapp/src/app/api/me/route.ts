import { apiError } from "@/lib/api/api-error";
import { requireAuth } from "@/lib/telegram/require-auth";

export async function GET(request: Request) {
  const auth = await requireAuth(request);
  if (!auth) {
    return apiError("UNAUTHORIZED", "Требуется авторизация Telegram");
  }

  const { user } = auth;

  return Response.json({
    id: user.id,
    tgId: user.tgId.toString(),
    username: user.username,
    displayName: user.displayName,
    writeAccessGranted: user.writeAccessGranted,
    role: user.role,
    xp: user.xp,
    karma: user.karma,
  });
}
