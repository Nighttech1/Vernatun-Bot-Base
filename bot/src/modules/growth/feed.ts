import { createHmac } from "node:crypto";
import type { GrowthEvent, PrismaClient } from "@prisma/client";

export const EVENT_URL = "https://content.vernatunspeakclub.com/api/growth-workspace/analytics/events";
const BATCH = 100;

export function referral(text: string): string | undefined {
  return /^\/start(?:@vernatunbot)?\s+gc_([A-Za-z0-9][A-Za-z0-9_-]{0,60})$/i.exec(text.trim())?.[1];
}

export function toGrowthEvent(row: GrowthEvent, key: string) {
  const digest = (type: string, id: string) => createHmac("sha256", key).update(type + ":" + id).digest("hex");
  return {
    kind: row.kind,
    id: digest("event", row.id),
    personId: digest("participant", row.userId),
    at: row.occurredAt.toISOString(),
    ...(row.contentId ? { contentId: row.contentId } : {}),
  };
}

export async function flushGrowthEvents(db: PrismaClient, token: string, identityKey: string, transport = fetch) {
  const rows = await db.growthEvent.findMany({
    where: { deliveredAt: null }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }], take: BATCH,
  });
  if (!rows.length) return 0;
  const response = await transport(EVENT_URL, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(12_000),
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "bot", events: rows.map(row => toGrowthEvent(row, identityKey)) }),
  });
  if (!response.ok) throw new Error("event delivery HTTP " + response.status);
  const receipt = await response.json() as { accepted?: number; replayed?: number };
  const { accepted, replayed } = receipt;
  if (typeof accepted !== "number" || !Number.isInteger(accepted) || accepted < 0 ||
      typeof replayed !== "number" || !Number.isInteger(replayed) || replayed < 0 ||
      accepted + replayed !== rows.length) throw new Error("incomplete event receipt");
  await db.growthEvent.updateMany({
    where: { id: { in: rows.map(row => row.id) }, deliveredAt: null }, data: { deliveredAt: new Date() },
  });
  return rows.length;
}

export function startGrowthDelivery(db: PrismaClient) {
  const token = process.env.GROWTH_BOT_EVENT_SECRET?.trim();
  const identityKey = process.env.GROWTH_BOT_IDENTITY_KEY?.trim();
  if (!token || !identityKey || token.length < 32 || identityKey.length < 32 || token === identityKey) return;
  let delay = 30_000;
  const tick = async () => {
    try {
      const count = await flushGrowthEvents(db, token, identityKey);
      delay = count === BATCH ? 1000 : 30_000;
    } catch {
      console.warn("[growth] Отложена доставка событий ситцентру");
      delay = Math.min(900_000, Math.max(30_000, delay * 2));
    }
    setTimeout(tick, delay).unref();
  };
  void tick();
}
