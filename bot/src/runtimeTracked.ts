import type { PrismaClient } from "@prisma/client";
import type { TrackedEnv } from "./userSync.js";

export type BotListenMode = "both" | "test_only" | "main_only" | "all";

export type ChatRoutingSnapshot = {
  listenMode: BotListenMode;
};

const TTL_MS = 2500;
let cache: { at: number; value: ChatRoutingSnapshot } | null = null;

function normalizeListenMode(raw: string | undefined): BotListenMode {
  const v = (raw ?? "both").trim().toLowerCase();
  if (v === "all" || v === "всё" || v === "все_чаты") return "all";
  if (v === "test_only" || v === "test") return "test_only";
  if (v === "main_only" || v === "main") return "main_only";
  return "both";
}

export function invalidateChatRoutingCache(): void {
  cache = null;
}

export async function getChatRoutingSnapshot(prisma: PrismaClient): Promise<ChatRoutingSnapshot> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) {
    return cache.value;
  }
  const row = await prisma.contentConfig.findUnique({
    where: { id: 1 },
    select: { botListenMode: true },
  });
  const value: ChatRoutingSnapshot = {
    listenMode: normalizeListenMode(row?.botListenMode),
  };
  cache = { at: now, value };
  return value;
}

export function isTrackedWithRouting(
  chatId: number | undefined,
  env: TrackedEnv,
  routing: ChatRoutingSnapshot,
): boolean {
  if (chatId == null) return false;
  const s = String(chatId);
  const isTest = s === env.testChatId;
  const isMain = env.mainChatId !== "" && s === env.mainChatId;

  if (routing.listenMode === "test_only") {
    if (!isTest) return false;
  } else if (routing.listenMode === "main_only") {
    if (!isMain) return false;
  } else {
    // both и all — слушаем тест и основной (канал не обрабатываем)
    if (!isTest && !isMain) return false;
  }

  return true;
}

export async function isTrackedChatAsync(
  chatId: number | undefined,
  env: TrackedEnv,
  prisma: PrismaClient,
): Promise<boolean> {
  const r = await getChatRoutingSnapshot(prisma);
  return isTrackedWithRouting(chatId, env, r);
}
