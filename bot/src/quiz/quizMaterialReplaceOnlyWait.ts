/** Ожидание текста материала после /quiz_content без аргументов (только сохранить в БД, без запуска ИИ). */

const WAIT_MS = 15 * 60 * 1000;
const awaiting = new Map<number, NodeJS.Timeout>();

export function cancelAwaitingQuizMaterialReplaceOnly(userId: number): void {
  const t = awaiting.get(userId);
  if (t) clearTimeout(t);
  awaiting.delete(userId);
}

export function startAwaitingQuizMaterialReplaceOnly(userId: number): void {
  cancelAwaitingQuizMaterialReplaceOnly(userId);
  const timer = setTimeout(() => {
    awaiting.delete(userId);
  }, WAIT_MS);
  awaiting.set(userId, timer);
}

export function isAwaitingQuizMaterialReplaceOnly(userId: number): boolean {
  return awaiting.has(userId);
}
