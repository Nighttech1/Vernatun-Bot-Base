/** Ожидание следующего сообщения после /announce_prompt (кнопка «Промт анонса»). */

const awaitingPromptReplace = new Map<number, number>();

const DEFAULT_AWAIT_MS = 30 * 60 * 1000;

export function isAwaitingAnnouncePromptReplace(uid: number): boolean {
  const until = awaitingPromptReplace.get(uid);
  if (until == null) return false;
  if (Date.now() > until) {
    awaitingPromptReplace.delete(uid);
    return false;
  }
  return true;
}

export function clearAwaitingAnnouncePromptReplace(uid: number): void {
  awaitingPromptReplace.delete(uid);
}

export function armAwaitingAnnouncePromptReplace(
  uid: number,
  waitMs: number = DEFAULT_AWAIT_MS,
): void {
  awaitingPromptReplace.set(uid, Date.now() + waitMs);
}
