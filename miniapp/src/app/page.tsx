"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { retrieveRawInitData } from "@telegram-apps/sdk-react";
import "./schedule.css";

type Meeting = {
  id: string;
  title: string;
  kind: string;
  startAt: string;
  endAt: string | null;
  location: string;
  description: string;
  terms: string;
  transfer: boolean;
  booked: boolean;
  status: string;
  closed: boolean;
  remaining: number | null;
};
type Calendar = {
  events: Meeting[];
  now: string;
  updatedAt: string;
  stale: boolean;
};
const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
const zone = "Europe/Moscow";
const monthKey = (date: string) =>
  new Date(Date.parse(date) + 3 * 3600000).toISOString().slice(0, 7);
function shiftMonth(key: string, offset: number) {
  const [year, month] = key.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + offset, 1, 12))
    .toISOString()
    .slice(0, 7);
}
function format(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: zone,
    ...options,
  }).format(new Date(date));
}
const monthName = (month: string) =>
  format(month + "-15T12:00:00Z", { month: "long", year: "numeric" }).replace(
    / г\.$/,
    "",
  );
const clock = (date: string) =>
  format(date, { hour: "2-digit", minute: "2-digit" });
const timeRange = (e: Meeting) =>
  clock(e.startAt) + (e.endAt ? "–" + clock(e.endAt) : "");
const chat = "https://t.me/vernatunbot?start=schedule";

export default function Home() {
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  const [month, setMonth] = useState("");
  const [mine, setMine] = useState(false);
  const [selection, select] = useState<string | null>(null);
  const [external, setExternal] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const auth = useRef("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++sequence.current;
    try {
      const r = await fetch(base + "/api/calendar", {
        cache: "no-store",
        headers: { Authorization: "tma " + auth.current },
      });
      if (version !== sequence.current) return;
      if (r.status === 401) {
        setExternal(true);
        return;
      }
      if (!r.ok) throw new Error();
      const data: Calendar = await r.json();
      if (version !== sequence.current) return;
      setCalendar(data);
      setMonth((value) => value || monthKey(data.now));
      setError("");
    } catch {
      if (version === sequence.current)
        setError("Не удалось обновить афишу. Проверьте соединение.");
    }
  }, []);
  useEffect(() => {
    try {
      auth.current = retrieveRawInitData() || "";
    } catch {
      auth.current = "";
    }
    if (!auth.current) {
      setExternal(true);
      return;
    }
    void refresh();
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    const timer = setInterval(visible, 60000);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);

  async function change(e: Meeting) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch(
        base + "/api/events/" + encodeURIComponent(e.id) + "/booking",
        {
          method: e.booked ? "DELETE" : "POST",
          headers: {
            Authorization: "tma " + auth.current,
            "Content-Type": "application/json",
          },
          body: e.booked
            ? undefined
            : JSON.stringify({ paymentAcknowledged: e.transfer }),
        },
      );
      const data = await r.json();
      if (!r.ok)
        throw new Error(
          data.message || data.error?.message || "Попробуйте ещё раз.",
        );
      ++sequence.current;
      setCalendar(
        (prev) =>
          prev && {
            ...prev,
            events: prev.events.map((row) =>
              row.id === e.id ? { ...row, booked: data.booked } : row,
            ),
          },
      );
      setNotice(data.booked ? "Вы записаны" : "Запись отменена");
    } catch (err) {
      setNotice(
        err instanceof Error
          ? err.message
          : "Проверьте запись после обновления.",
      );
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  const event = calendar?.events.find((e) => e.id === selection);
  const current = calendar && monthKey(calendar.now);
  const upcoming =
    calendar?.events.filter(
      (e) => e.status === "published" && e.startAt > calendar.now,
    ) ?? [];
  const filtered = mine
    ? (calendar?.events.filter((e) => e.booked) ?? [])
    : upcoming.filter((e) => monthKey(e.startAt) === month);
  const next = upcoming.find((e) => monthKey(e.startAt) > month);
  const inactive =
    event &&
    (event.status !== "published" ||
      event.closed ||
      event.startAt <= calendar!.now);
  function switchTab(tab: boolean) {
    setMine(tab);
    select(null);
    setNotice("");
  }

  return (
    <main className="agenda">
      <header className="mast">
        <span className="mark" aria-hidden>
          Վ
        </span>
        <strong>Вернатун</strong>
        <span>Армянский клуб · Москва</span>
      </header>
      <nav aria-label="Разделы">
        <button aria-pressed={!mine} onClick={() => switchTab(false)}>
          Афиша
        </button>
        <button aria-pressed={mine} onClick={() => switchTab(true)}>
          Мои записи
        </button>
      </nav>
      {external ? (
        <section>
          <h1>Афиша клуба</h1>
          <p>
            Откройте @vernatunbot в Telegram и нажмите «Расписание и запись».
          </p>
          <a className="cta" href={chat}>
            Открыть чат в Telegram
          </a>
          <a className="aux" href="https://telegram.org/apps">
            Установить Telegram
          </a>
        </section>
      ) : (
        <>
          {error && (
            <p role="alert">
              {error}{" "}
              <button className="link" onClick={() => void refresh()}>
                Повторить
              </button>
            </p>
          )}
          {!calendar ? (
            !error && <p role="status">Загружаем встречи…</p>
          ) : (
            <>
              {calendar.stale && (
                <p className="warning">
                  Источник временно недоступен. Данные на{" "}
                  {format(calendar.updatedAt, {
                    day: "numeric",
                    month: "long",
                  })}
                  , {clock(calendar.updatedAt)} МСК.
                </p>
              )}
              {selection ? (
                <section>
                  <button
                    className="back"
                    onClick={() => {
                      select(null);
                      setNotice("");
                    }}
                  >
                    ← К списку
                  </button>
                  {event ? (
                    <>
                      <p className="category">{event.kind}</p>
                      <h1>{event.title}</h1>
                      <dl>
                        <dt>Когда</dt>
                        <dd>
                          {format(event.startAt, {
                            weekday: "long",
                            day: "numeric",
                            month: "long",
                          })}{" "}
                          · {timeRange(event)} МСК
                        </dd>
                        <dt>Где</dt>
                        <dd>{event.location || "Место уточняется"}</dd>
                        <dt>Участие</dt>
                        <dd>{event.terms}</dd>
                        {event.remaining !== null && (
                          <>
                            <dt>Свободных мест</dt>
                            <dd>{event.remaining}</dd>
                          </>
                        )}
                      </dl>
                      {event.description && (
                        <p className="description">{event.description}</p>
                      )}
                      {event.booked && event.status === "published" && (
                        <p className="confirmed">✓ Вы записаны</p>
                      )}
                      {inactive ? (
                        <p>
                          {event.status === "cancelled"
                            ? "Встреча отменена"
                            : "Запись закрыта"}
                        </p>
                      ) : (
                        <button
                          className={event.booked ? "secondary" : "cta"}
                          disabled={
                            busy ||
                            calendar.stale ||
                            (!event.booked && event.remaining === 0)
                          }
                          onClick={() => void change(event)}
                        >
                          {busy
                            ? "Проверяем запись…"
                            : event.booked
                              ? "Отменить запись"
                              : event.remaining === 0
                                ? "Мест нет"
                                : event.transfer
                                  ? "Я перевёл оплату · записаться"
                                  : "Записаться"}
                        </button>
                      )}
                    </>
                  ) : (
                    <h1>Встреча снята с афиши</h1>
                  )}
                  <p role="status">{notice}</p>
                </section>
              ) : (
                <section>
                  <div className="month">
                    <h1>{mine ? "Мои записи" : monthName(month)}</h1>
                    {!mine && (
                      <div>
                        <button
                          aria-label="Предыдущий месяц"
                          disabled={month <= (current || month)}
                          onClick={() => setMonth(shiftMonth(month, -1))}
                        >
                          ‹
                        </button>
                        <button
                          aria-label="Следующий месяц"
                          onClick={() => setMonth(shiftMonth(month, 1))}
                        >
                          ›
                        </button>
                      </div>
                    )}
                  </div>
                  {filtered.length > 0 ? (
                    <>
                      <p className="zone">Время московское</p>
                      <ul>
                        {filtered.map((e) => (
                          <li key={e.id}>
                            <button
                              className="meeting"
                              onClick={() => {
                                select(e.id);
                                setNotice("");
                              }}
                            >
                              <span className="date">
                                <b>{format(e.startAt, { day: "numeric" })}</b>
                                <small>
                                  {format(e.startAt, { month: "short" })}
                                </small>
                              </span>
                              <span className="summary">
                                <small>
                                  {e.kind} · {timeRange(e)}
                                </small>
                                <strong>{e.title}</strong>
                                <span>{e.location || "Место уточняется"}</span>
                                <span>
                                  {e.transfer ? "По предоплате" : e.terms}
                                </span>
                                <span>
                                  {e.status === "cancelled"
                                    ? "Встреча отменена"
                                    : e.booked
                                      ? "✓ Вы записаны"
                                      : e.closed
                                        ? "Запись закрыта"
                                        : e.remaining === 0
                                          ? "Мест нет"
                                          : e.remaining !== null
                                            ? "Свободно мест: " + e.remaining
                                            : ""}
                                </span>
                              </span>
                              <span aria-hidden>›</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>
                      {mine
                        ? "Здесь появятся встречи, на которые вы запишетесь."
                        : "На этот месяц пока нет предстоящих встреч."}
                    </p>
                  )}
                  {!mine && !filtered.length && next && (
                    <button
                      className="secondary"
                      onClick={() => setMonth(monthKey(next.startAt))}
                    >
                      Ближайшая встреча ·{" "}
                      {format(next.startAt, { day: "numeric", month: "long" })}{" "}
                      →
                    </button>
                  )}
                </section>
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
