/** Чередование: подряд не два хода одного игрока; после хода другого снова можно. */
export function canTakeAlternateTurn(lastProcessedUserId: number | null, userId: number): boolean {
  return lastProcessedUserId == null || lastProcessedUserId !== userId;
}
