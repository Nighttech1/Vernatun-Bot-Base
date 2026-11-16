/**
 * Часть 6 плана: куда слать автоматические посты, викторины, карточки и т.п.
 */

export type BroadcastChatMode = "auto" | "main" | "test" | "both";

export type RoutingEnv = {
  nodeEnv: string;
  testChatId: string;
  mainChatId: string;
  /** auto | main | test | both — см. resolveBroadcastTargets */
  broadcastChatMode: BroadcastChatMode;
};

export type BroadcastTarget = { chatId: string; label: string };
export type ListenMode = "both" | "test_only" | "main_only" | "all";

/**
 * Все целевые чаты для рассылки (может быть два: тест + основной).
 *
 * - **both** — всегда тест и (если задан) основной.
 * - **test** — только тест.
 * - **main** — только основной при непустом MAIN_CHAT_ID.
 * - **auto** — production и MAIN → только основной; не production и MAIN → **тест и основной**; иначе только тест.
 */
export function resolveBroadcastTargets(e: RoutingEnv): BroadcastTarget[] {
  const mode = e.broadcastChatMode ?? "auto";

  const uniqPush = (out: BroadcastTarget[], t: BroadcastTarget): void => {
    if (out.some((x) => x.chatId === t.chatId)) return;
    out.push(t);
  };

  if (mode === "both") {
    const out: BroadcastTarget[] = [];
    uniqPush(out, { chatId: e.testChatId, label: "тестовый чат (BROADCAST_CHAT_MODE=both)" });
    if (e.mainChatId) {
      uniqPush(out, { chatId: e.mainChatId, label: "основной чат (BROADCAST_CHAT_MODE=both)" });
    }
    return out;
  }

  if (mode === "test") {
    return [{ chatId: e.testChatId, label: "тестовый чат (режим BROADCAST_CHAT_MODE=test)" }];
  }

  if (mode === "main") {
    if (!e.mainChatId) {
      console.warn(
        "[routing] BROADCAST_CHAT_MODE=main, но MAIN_CHAT_ID пуст — некуда слать контент.",
      );
      return [];
    }
    return [{ chatId: e.mainChatId, label: "основной чат (режим BROADCAST_CHAT_MODE=main)" }];
  }

  // --- auto ---
  const isProd = e.nodeEnv === "production";
  if (isProd) {
    if (!e.mainChatId) {
      console.warn(
        "[routing] NODE_ENV=production, но MAIN_CHAT_ID пуст — автопосты в основной чат отключены.",
      );
      return [];
    }
    return [{ chatId: e.mainChatId, label: "основной чат (production, auto)" }];
  }

  // не production
  if (e.mainChatId) {
    const out: BroadcastTarget[] = [];
    uniqPush(out, { chatId: e.testChatId, label: "тестовый чат (auto: не production, дублирование с основным)" });
    uniqPush(out, {
      chatId: e.mainChatId,
      label: "основной чат (auto: не production, MAIN_CHAT_ID задан)",
    });
    return out;
  }
  return [{ chatId: e.testChatId, label: "тестовый чат (auto: не production, MAIN_CHAT_ID пуст)" }];
}

export function applyListenModeToTargets(
  targets: readonly BroadcastTarget[],
  e: RoutingEnv,
  listenMode: ListenMode,
): BroadcastTarget[] {
  if (listenMode === "both" || listenMode === "all") return [...targets];
  if (listenMode === "test_only") {
    return targets.filter((t) => t.chatId === e.testChatId);
  }
  if (!e.mainChatId) return [];
  return targets.filter((t) => t.chatId === e.mainChatId);
}

/**
 * Один «представительский» чат для старого кода (лог, игры как одна арена).
 * Если целей несколько — отдаём **основной**, если он в списке, иначе первый.
 */
export function resolveBroadcastChatId(e: RoutingEnv): BroadcastTarget | null {
  const ts = resolveBroadcastTargets(e);
  if (ts.length === 0) return null;
  if (ts.length === 1) return ts[0]!;
  const mainT = e.mainChatId ? ts.find((t) => t.chatId === e.mainChatId) : undefined;
  return mainT ?? ts[0]!;
}

export function formatBroadcastTargetsHint(ts: readonly BroadcastTarget[]): string {
  if (ts.length === 0) return "ни один целевой чат не настроен";
  if (ts.length === 1) return `${ts[0]!.label} (chat_id=${ts[0]!.chatId})`;
  return ts.map((t) => `${t.label} (chat_id=${t.chatId})`).join(" и ");
}
