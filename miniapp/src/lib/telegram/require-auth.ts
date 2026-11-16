import type { User } from "@prisma/client";

import { upsertUserFromTelegram } from "@/lib/user/upsert-from-telegram";
import {
  validateInitData,
  type ValidatedInitData,
} from "@/lib/telegram/validate-init-data";

export type AuthContext = {
  initData: ValidatedInitData;
  user: User;
};

function getBotToken(): string | null {
  return process.env.BOT_TOKEN?.trim() || null;
}

function parseAuthHeader(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, raw] = header.split(" ", 2);
  if (scheme?.toLowerCase() !== "tma" || !raw) return null;
  return raw.trim();
}

export async function requireAuth(
  request: Request,
): Promise<AuthContext | null> {
  const botToken = getBotToken();
  const rawInitData = parseAuthHeader(request);
  if (!botToken || !rawInitData) return null;

  const initData = validateInitData(rawInitData, botToken);
  if (!initData) return null;

  const user = await upsertUserFromTelegram(initData.user);
  return { initData, user };
}
