"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { retrieveRawInitData } from "@telegram-apps/sdk-react";
import Image from "next/image";
import { CalendarDays, ChevronLeft, ChevronRight, Check, List } from "lucide-react";
import FamilyInvites from "@/components/family/FamilyInvites";
import { MonthCalendar, moscowDay } from "./month-calendar";
import { MeetingGallery } from "./meeting-gallery";
import "./schedule.css";

type Meeting = {
  id: string;
  title: string;
  kind: string;
  kindSlug: string;
  cover: string | null;
  fee: string | null;
  startAt: string;
  endAt: string | null;
  location: string;
  description: string;
  transfer: boolean;
  booked: boolean;
  chatUrl: string | null;
  status: string;
  closed: boolean;
  remaining: number | null;
};
type Calendar = {
  events: Meeting[];
  galleries?: Record<string, string[]>;
  now: string;
  updatedAt: string;
  stale: boolean;
  links?: { channelUrl: string | null; chatUrl: string | null } | null;
};
const base = process.env.NEXT_PUBLIC_BASE_PATH || "";
const zone = "Europe/Moscow";
const monthKey = (date: string) =>
  moscowDay(date).slice(0, 7);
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
const paymentDetails = "8 977 557 00 01 (Т-Банк)";
const chat = "https://t.me/vernatunbot?start=schedule";

const coverKinds = new Set([
  "conversation",
  "dance",
  "volleyball",
  "tablegames",
]);

function MeetingPhoto({ event }: { event: Meeting }) {
  const fallback = coverKinds.has(event.kindSlug)
    ? base + "/club/" + event.kindSlug + ".webp"
    : null;
  const [failed, setFailed] = useState<string[]>([]);
  const src = [event.cover, fallback].find(
    (url) => url && !failed.includes(url),
  );
  return src ? (
    <Image
      unoptimized
      className="cover"
      width={800}
      height={450}
      src={src}
      alt={event.cover === src ? event.title : event.kind}
      onError={() => setFailed((prev) => [...prev, src])}
    />
  ) : null;
}

function Description({ text }: { text: string }) {
  const parts = text.split(/(https:\/\/[^\s<>"«»]+)/gi);
  return (
    <p className="description">
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const href = part.replace(/[.,!?;:)\]]+$/, "");
        return (
          <span key={i}>
            <a href={href} target="_blank" rel="noopener noreferrer">
              {href}
            </a>
            {part.slice(href.length)}
          </span>
        );
      })}
    </p>
  );
}

function bookingLabel(e: Meeting) {
  if (e.status === "cancelled") return "Встреча отменена";
  if (e.booked) return "Вы записаны";
  if (e.closed) return "Запись закрыта";
  if (e.remaining === 0) return "Мест нет";
  return e.remaining === null ? null : "Свободно мест: " + e.remaining;
}

export default function Home() {
  const [calendar, setCalendar] = useState<Calendar | null>(null);
  const [month, setMonth] = useState("");
  const [view, setView] = useState<"list" | "calendar">("list");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const [mine, setMine] = useState(false);
  const [selection, select] = useState<string | null>(null);
  const [external, setExternal] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [bookingDialog, setBookingDialog] = useState<"payment" | "confirmed" | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const requestPending = useRef(false);
  const auth = useRef("");
  const sequence = useRef(0);
  const pendingRefresh = useRef<number | null>(null);
  const refresh = useCallback(async () => {
    if (!auth.current || pendingRefresh.current === sequence.current) return;
    const version = ++sequence.current;
    pendingRefresh.current = version;
    try {
      const r = await fetch(base + "/api/calendar", {
        cache: "no-store",
        signal: AbortSignal.timeout(55000),
        headers: { Authorization: "tma " + auth.current },
      });
      if (version !== sequence.current) return;
      if (r.status === 401) {
        auth.current = "";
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
    } finally {
      if (pendingRefresh.current === version) pendingRefresh.current = null;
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
    const timer = setInterval(visible, 5000);
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    window.addEventListener("online", visible);
    return () => {
      sequence.current += 1;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("online", visible);
    };
  }, [refresh]);

  useEffect(() => {
    const element = dialog.current;
    if (!element || !bookingDialog) return;
    if (!element.open) element.showModal();
  }, [bookingDialog]);

  async function change(e: Meeting, paymentAcknowledged = false) {
    if (requestPending.current) return;
    requestPending.current = true;
    setBusy(true);
    setNotice("");
    try {
      const r = await fetch(
        base + "/api/events/" + encodeURIComponent(e.id) + "/booking",
        {
          method: e.booked ? "DELETE" : "POST",
          signal: AbortSignal.timeout(10000),
          headers: {
            Authorization: "tma " + auth.current,
            "Content-Type": "application/json",
          },
          body: e.booked
            ? undefined
            : JSON.stringify({ paymentAcknowledged }),
        },
      );
      const data = await r.json().catch(() => null);
      if (!r.ok || typeof data?.booked !== "boolean")
        throw new Error(
          data?.message || data?.error?.message || "Попробуйте ещё раз.",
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
      if (data.booked) setBookingDialog("confirmed");
      else setNotice("Запись отменена");
    } catch (err) {
      setNotice(
        err instanceof Error && !["TimeoutError", "AbortError", "TypeError"].includes(err.name)
          ? err.message
          : "Проверьте запись после обновления.",
      );
    } finally {
      requestPending.current = false;
      setBusy(false);
      void refresh();
    }
  }

  const event = calendar?.events.find((e) => e.id === selection);
  const gallery = event ? calendar?.galleries?.[event.kindSlug] ?? [] : [];
  const current = calendar && monthKey(calendar.now);
  const upcoming =
    calendar?.events.filter(
      (e) => e.status === "published" && e.startAt > calendar.now,
    ) ?? [];
  const monthMeetings = (view === "calendar"
    ? (calendar?.events.filter((e) => e.status === "published" || e.status === "completed") ?? [])
    : upcoming
  ).filter((e) => monthKey(e.startAt) === month);
  const filtered = mine
    ? (calendar?.events.filter((e) => e.booked) ?? [])
    : view === "calendar" && selectedDay
      ? monthMeetings.filter((e) => moscowDay(e.startAt) === selectedDay)
      : monthMeetings;
  const next = upcoming.find((e) => monthKey(e.startAt) > month);
  const inactive =
    event &&
    (event.status !== "published" ||
      event.closed ||
      event.startAt <= calendar!.now);
  const payableEvent = event && !inactive && !calendar?.stale ? event : null;
  function changeMonth(value: string) {
    setMonth(value);
    setSelectedDay(null);
  }
  function switchTab(tab: boolean) {
    setMine(tab);
    select(null);
    setNotice("");
  }

  return (
    <main className="agenda">
      <header className="mast">
        <Image
          src={base + "/club/emblem.webp"}
          width={52}
          height={52}
          unoptimized
          alt=""
        />
        <div className="brand">
          <strong>Вернатун</strong>
          <span>Армянский разговорный клуб</span>
        </div>
        {!external && calendar && (
          <button className="my-bookings" aria-pressed={mine} onClick={() => switchTab(!mine)}>
            {mine ? "К афише" : "Мои записи"}
          </button>
        )}
      </header>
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
                  Не удалось обновить расписание. Последнее обновление{" "}
                  {format(calendar.updatedAt, {
                    day: "numeric",
                    month: "long",
                  })}
                  , {clock(calendar.updatedAt)} МСК.
                </p>
              )}
              {selection ? (
                <section>
                  <div className="event-heading">
                    <h1>{event?.title ?? "Встреча снята с афиши"}</h1>
                    <button
                      className="back"
                      onClick={() => {
                        select(null);
                        setNotice("");
                      }}
                    >
                      <ChevronLeft size={16} aria-hidden />
                      {mine ? "К моим записям" : "К афише"}
                    </button>
                  </div>
                  {event ? (
                    <>
                      <MeetingPhoto key={event.id} event={event} />
                      {event.description && (
                        <Description text={event.description} />
                      )}
                      {gallery.length > 0 && (
                        <MeetingGallery key={event.id} ids={gallery} title={event.kind} />
                      )}
                      <dl>
                        <dt>Место</dt>
                        <dd>{event.location || "Будет известно позже"}</dd>
                        <dt>Время</dt>
                        <dd>
                          {format(event.startAt, {
                            weekday: "long",
                            day: "numeric",
                            month: "long",
                          })}{" "}
                          · <strong>{timeRange(event)} МСК</strong>
                        </dd>
                        {event.remaining !== null && (
                          <>
                            <dt>Свободных мест</dt>
                            <dd>{event.remaining}</dd>
                          </>
                        )}
                        <dt>Ссылка на чат</dt>
                        <dd>
                          {event.chatUrl ? (
                            <a href={event.chatUrl} target="_blank" rel="noopener noreferrer">Открыть чат</a>
                          ) : "Будет известно позже"}
                        </dd>
                        <dt>Стоимость</dt>
                        <dd>{event.fee || "Будет известно позже"}</dd>
                      </dl>
                      {event.booked && event.status === "published" && (
                        <p className="confirmed" role="status">
                          <Check size={19} aria-hidden /> Вы записаны
                        </p>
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
                          onClick={() => {
                            if (event.booked || !event.transfer) void change(event);
                            else {
                              setNotice("");
                              setBookingDialog("payment");
                            }
                          }}
                        >
                          {busy
                            ? "Проверяем запись…"
                            : event.booked
                              ? "Отменить запись"
                              : event.remaining === 0
                                ? "Мест нет"
                                : "Записаться"}
                        </button>
                      )}
                    </>
                  ) : null}
                  {event?.booked && event.status === "published" && <FamilyInvites />}
                  {notice && !bookingDialog && <p role="status">{notice}</p>}
                </section>
              ) : (
                <section>
                  <div className="agenda-heading">
                    <h1>{mine ? "Мои записи" : "Афиша"}</h1>
                    {!mine && (
                      <div className="month" role="group" aria-label="Месяц афиши">
                        <button
                          aria-label="Предыдущий месяц"
                          disabled={month <= (current || month)}
                          onClick={() => changeMonth(shiftMonth(month, -1))}
                        >
                          <ChevronLeft size={18} aria-hidden />
                        </button>
                        <h2 aria-label={monthName(month)}>
                          {format(month + "-15T12:00:00Z", { month: "long" })}
                          <span className="month-year"> {month.slice(0, 4)}</span>
                        </h2>
                        <button
                          aria-label="Следующий месяц"
                          onClick={() => changeMonth(shiftMonth(month, 1))}
                        >
                          <ChevronRight size={18} aria-hidden />
                        </button>
                      </div>
                    )}
                  </div>
                  {!mine && (
                    <div className="view-toggle" role="group" aria-label="Вид афиши">
                      <button aria-label="Список" aria-pressed={view === "list"} onClick={() => setView("list")}>
                        <List size={19} aria-hidden />
                        <span>Список</span>
                      </button>
                      <button aria-label="Календарь" aria-pressed={view === "calendar"} onClick={() => setView("calendar")}>
                        <CalendarDays size={19} aria-hidden />
                        <span>Календарь</span>
                      </button>
                    </div>
                  )}
                  {!mine && view === "calendar" && (
                    <MonthCalendar
                      month={month}
                      today={moscowDay(calendar.now)}
                      selected={selectedDay}
                      events={monthMeetings}
                      onSelect={setSelectedDay}
                    />
                  )}
                  {filtered.length > 0 ? (
                    <>
                      <ul>
                        {filtered.map((e, index) => (
                          <li key={e.id}>
                            {mine &&
                              (!index ||
                                monthKey(filtered[index - 1].startAt) !==
                                  monthKey(e.startAt)) && (
                                <h2 className="booked-month">
                                  {monthName(monthKey(e.startAt))}
                                </h2>
                              )}
                            <button
                              className="meeting"
                              onClick={() => {
                                select(e.id);
                                setNotice("");
                              }}
                            >
                              <time
                                className="date"
                                dateTime={e.startAt}
                                aria-label={format(e.startAt, {
                                  day: "numeric",
                                  month: "long",
                                })}
                              >
                                {format(e.startAt, { day: "numeric" })}
                              </time>
                              <span className="summary">
                                <strong>{e.title}</strong>
                                <span>{e.location || "Будет известно позже"}</span>
                                {e.fee && <span>{e.fee}</span>}
                                <span className="time-line">
                                  <b>{timeRange(e)}</b>
                                  {bookingLabel(e) && (
                                    <small
                                      className={
                                        e.booked && e.status === "published"
                                          ? "booked"
                                          : ""
                                      }
                                    >
                                      {e.booked && e.status === "published" && (
                                        <Check size={13} aria-hidden />
                                      )}
                                      {bookingLabel(e)}
                                    </small>
                                  )}
                                </span>
                              </span>
                              <ChevronRight
                                size={17}
                                aria-hidden
                                className="disclose"
                              />
                            </button>
                          </li>
                        ))}
                      </ul>
                    </>
                  ) : (
                    <p>
                      {mine
                        ? "Здесь появятся встречи, на которые вы запишетесь."
                        : view === "calendar" && selectedDay
                          ? "На этот день нет встреч."
                          : "На этот месяц пока нет встреч."}
                    </p>
                  )}
                  {!mine && !monthMeetings.length && next && (
                    <button
                      className="secondary"
                      onClick={() => changeMonth(monthKey(next.startAt))}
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
      <dialog
        className="booking-dialog"
        ref={dialog}
        aria-labelledby="booking-dialog-title"
        onCancel={(e) => { if (requestPending.current) e.preventDefault(); }}
        onClose={() => {
          setBookingDialog(null);
          setNotice("");
        }}
      >
        {bookingDialog === "payment" && (
          <>
            <h2 id="booking-dialog-title">Оплата встречи</h2>
            {payableEvent ? <p>
              {payableEvent.kindSlug === "volleyball"
                ? "Стоимость до 2 000 ₽. Уточните точную сумму у организатора перед переводом."
                : payableEvent.fee
                ? <>Переведите <strong>{payableEvent.fee}</strong> по номеру:</>
                : "Сумма уточняется у организатора. Номер для перевода:"}
            </p> : <p>{calendar?.stale ? "Уточняем расписание." : "Запись на встречу закрыта."}</p>}
            {payableEvent && <p className="payment-details">{paymentDetails}</p>}
            {notice && <p role="alert">{notice}</p>}
            <button className="cta" disabled={busy || !payableEvent} onClick={() => payableEvent && void change(payableEvent, true)}>
              {busy ? "Записываем…" : "Готово"}
            </button>
            <button className="secondary" disabled={busy} onClick={() => dialog.current?.close()}>
              Назад
            </button>
          </>
        )}
        {bookingDialog === "confirmed" && (
          <>
            <h2 id="booking-dialog-title">Вы записаны!</h2>
            <p>Ждём вас на встрече.</p>
            <button className="cta" onClick={() => dialog.current?.close()}>Закрыть</button>
          </>
        )}
      </dialog>
      {!external && (calendar?.links?.channelUrl || calendar?.links?.chatUrl) && (
        <footer className="club-links" aria-label="Вернатун в Telegram">
          {calendar.links.channelUrl && <a href={calendar.links.channelUrl} target="_blank" rel="noopener noreferrer">Канал клуба ↗</a>}
          {calendar.links.chatUrl && <a href={calendar.links.chatUrl} target="_blank" rel="noopener noreferrer">Общий чат ↗</a>}
        </footer>
      )}
    </main>
  );
}
