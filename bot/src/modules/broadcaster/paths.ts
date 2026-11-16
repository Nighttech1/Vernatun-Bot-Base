import path from "node:path";
import { fileURLToPath } from "node:url";

const botRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

const defaultUsersCsv = path.join(botRootDir, "data", "users.csv");
const defaultStatsCsv = path.join(botRootDir, "data", "broadcast_stats.csv");

/** Для selftest: BROADCASTER_USERS_CSV / BROADCASTER_STATS_CSV переопределяют пути. */
export function resolveUsersCsvPath(): string {
  const o = process.env.BROADCASTER_USERS_CSV?.trim();
  return o || defaultUsersCsv;
}

export function resolveBroadcastStatsCsvPath(): string {
  const o = process.env.BROADCASTER_STATS_CSV?.trim();
  return o || defaultStatsCsv;
}

export const USERS_CSV_PATH = defaultUsersCsv;
export const BROADCAST_STATS_CSV_PATH = defaultStatsCsv;

export const USERS_CSV_HEADERS = ["user_id", "username", "first_name", "joined_date"] as const;
export const BROADCAST_STATS_HEADERS = [
  "broadcast_id",
  "user_id",
  "response",
  "responded_at",
  "confirmation_sent",
  "payment_prompt_sent",
  "payment_confirmed",
] as const;
