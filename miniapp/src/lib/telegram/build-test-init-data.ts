import { createHmac } from "node:crypto";

import type { TelegramWebAppUser } from "./validate-init-data";

function buildDataCheckString(params: URLSearchParams): string {
  return [...params.entries()]
    .filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

/** Generates valid initData for tests and local API smoke. */
export function buildTestInitData(
  botToken: string,
  user: TelegramWebAppUser,
  authDate = Math.floor(Date.now() / 1000),
): string {
  const params = new URLSearchParams({
    auth_date: String(authDate),
    user: JSON.stringify(user),
  });

  const secretKey = createHmac("sha256", "WebAppData")
    .update(botToken)
    .digest();
  const hash = createHmac("sha256", secretKey)
    .update(buildDataCheckString(params))
    .digest("hex");

  params.set("hash", hash);
  return params.toString();
}
