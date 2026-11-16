/** Все расписания анонсов (неделя + слоты публикации) считаются по московскому времени. */
export const LESSON_ANNOUNCE_WALL_TZ = "Europe/Moscow";

/** «Настенные часы» в заданной IANA-зоне: календарная дата и время для слотов / напоминаний. */
export function getWallClockInTimeZone(date: Date, timeZone: string): {
  ymd: string;
  dow: number;
  hour: number;
  minute: number;
} {
  let dtf: Intl.DateTimeFormat;
  try {
    dtf = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
  } catch {
    throw new Error(`Неизвестная зона IANA: ${timeZone}`);
  }
  const parts = dtf.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const wd = get("weekday");
  const dowMap: Record<string, number> = {
    Sun: 0,
    Mon: 1,
    Tue: 2,
    Wed: 3,
    Thu: 4,
    Fri: 5,
    Sat: 6,
  };
  const dow = dowMap[wd] ?? 0;
  const month = get("month");
  const day = get("day");
  const year = get("year");
  const hour = parseInt(get("hour"), 10);
  const minute = parseInt(get("minute"), 10);
  const ymd = `${year}-${month}-${day}`;
  return { ymd, dow, hour, minute };
}
