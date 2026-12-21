import type { PrismaClient } from "@prisma/client";
import type { Telegram } from "telegraf";

/**
 * Kept for deployed entry points that still start the legacy website feed.
 * Website releases (even with telegram=true) do not authorize a channel post.
 * Only articleDesk can publish, after matching an announced meeting and approval.
 */
export function startArticleAnnouncements(_prisma: PrismaClient, _telegram: Telegram, _channel: string): undefined {
  return undefined;
}
