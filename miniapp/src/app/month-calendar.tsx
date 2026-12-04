"use client";

const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];

export const moscowDay = (date: string) =>
  new Date(Date.parse(date) + 3 * 3600000).toISOString().slice(0, 10);

type CalendarMeeting = {
  id: string;
  title: string;
  startAt: string;
  booked: boolean;
  status: string;
};

export function MonthCalendar({
  month,
  today,
  selected,
  events,
  onSelect,
}: {
  month: string;
  today: string;
  selected: string | null;
  events: CalendarMeeting[];
  onSelect: (day: string | null) => void;
}) {
  const [year, number] = month.split("-").map(Number);
  const first = (new Date(Date.UTC(year, number - 1, 1)).getUTCDay() + 6) % 7;
  const days = new Date(Date.UTC(year, number, 0)).getUTCDate();
  const count = Math.ceil((first + days) / 7) * 7;
  const byDay = new Map<string, CalendarMeeting[]>();
  for (const event of events) {
    const day = moscowDay(event.startAt);
    const group = byDay.get(day) ?? [];
    group.push(event);
    byDay.set(day, group);
  }

  return (
    <>
      <div className="calendar-grid" aria-label="Календарь встреч">
        {weekdays.map((day) => <span key={day} className="weekday">{day}</span>)}
        {Array.from({ length: count }, (_, index) => {
          const number = index - first + 1;
          if (number < 1 || number > days) {
            return <span key={index} className="calendar-blank" aria-hidden />;
          }
          const day = month + "-" + String(number).padStart(2, "0");
          const meetings = byDay.get(day) ?? [];
          const mine = meetings.filter((event) => event.booked && event.status !== "cancelled").length;
          const label = new Intl.DateTimeFormat("ru-RU", {
            day: "numeric", month: "long", timeZone: "Europe/Moscow",
          }).format(new Date(day + "T12:00:00Z"));
          return (
            <button
              key={day}
              className="calendar-day"
              aria-current={day === today ? "date" : undefined}
              aria-pressed={day === selected}
              aria-label={`${label}. Встреч: ${meetings.length}. Моих записей: ${mine}.`}
              onClick={() => onSelect(day === selected ? null : day)}
            >
              <span className="day-number">{number}</span>
              {meetings.length > mine && <span className="day-marker club" aria-hidden />}
              {mine > 0 && <span className="day-marker reserved" aria-hidden />}
            </button>
          );
        })}
      </div>
      <div className="calendar-legend">
        <span><i className="day-marker club" />Встречи клуба</span>
        <span><i className="day-marker reserved" />Мои записи</span>
      </div>
    </>
  );
}
