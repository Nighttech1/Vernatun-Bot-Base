/** Календарный день UTC (без времени суток). */
export function utcDayOnly(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

/**
 * Серия «активных» дней UTC: первое начисление XP за день двигает счётчик;
 * повторные начисления в тот же день streak не меняют.
 */
export function computeStreakAdvance(
  lastStreakUtcDate: Date | null,
  currentStreak: number,
  now: Date,
): { streak: number; lastStreakUtcDate: Date } {
  const today = utcDayOnly(now);
  if (lastStreakUtcDate == null) {
    return { streak: 1, lastStreakUtcDate: today };
  }
  const last = utcDayOnly(lastStreakUtcDate);
  if (last.getTime() === today.getTime()) {
    return { streak: Math.max(1, currentStreak), lastStreakUtcDate: today };
  }
  const yesterday = new Date(today);
  yesterday.setUTCDate(yesterday.getUTCDate() - 1);
  if (last.getTime() === yesterday.getTime()) {
    return { streak: currentStreak + 1, lastStreakUtcDate: today };
  }
  return { streak: 1, lastStreakUtcDate: today };
}

/** Множитель драм за сообщение: серия 1 → 1.0, до 10 дней — шаг +4% за день, дальше плато. */
export function streakXpMultiplier(streak: number): number {
  const s = Math.min(Math.max(streak, 1), 10);
  return 1 + (s - 1) * 0.04;
}
