"use client";

import { useEffect, useState } from "react";
import { requestWriteAccess, retrieveRawInitData } from "@telegram-apps/sdk-react";

const endpoint = (process.env.NEXT_PUBLIC_BASE_PATH || "") + "/api/family-invites";

async function membership(method: "GET" | "POST", signal?: AbortSignal) {
  const response = await fetch(endpoint, {
    method, cache: "no-store", signal,
    headers: { Authorization: "tma " + retrieveRawInitData() },
  });
  if (!response.ok) throw new Error("family_unavailable");
  const body = await response.json();
  if (typeof body.subscribed !== "boolean") throw new Error("invalid_status");
  return body.subscribed as boolean;
}

export default function FamilyInvites() {
  const [subscribed, setSubscribed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    void membership("GET", controller.signal).then((value) => {
      if (value && !controller.signal.aborted) setSubscribed(true);
    }).catch(() => {});
    return () => controller.abort();
  }, []);
  async function subscribe() {
    if (busy || subscribed) return;
    setBusy(true);
    setNotice("");
    try {
      const raw = new URLSearchParams(retrieveRawInitData());
      const user = JSON.parse(raw.get("user") || "{}");
      if (user.allows_write_to_pm !== true) {
        if (!requestWriteAccess.isAvailable()) throw new Error("unsupported");
        const status = await requestWriteAccess({ timeout: 30000 });
        if (status !== "allowed") {
          setNotice("Рассылка не подключена. Ваша запись на встречу сохранена.");
          return;
        }
      }
      if (!await membership("POST")) throw new Error("not_saved");
      setSubscribed(true);
    } catch {
      setNotice("Подключить приглашения можно в чате бота кнопкой «Вступить в семью».");
      setFallback(true);
    } finally {
      setBusy(false);
    }
  }
  if (subscribed) return <p role="status">✓ Приглашения включены</p>;
  return <div>
    <button className="cta" disabled={busy} onClick={() => void subscribe()}>
      {busy ? "Подключаем…" : "Получать приглашения на следующие встречи"}
    </button>
    {notice && <p role="status">{notice}</p>}
    {fallback && <a className="aux" href="https://t.me/vernatunbot?start=schedule">Открыть чат бота</a>}
  </div>;
}
