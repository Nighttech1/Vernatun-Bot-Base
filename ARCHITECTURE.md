# ARCHITECTURE.md — Telegram Mini App «Вернатун»

> Версия: 1.0 · Статус: **готово к реализации**  
> Источники: `Tasks/Miniweb calendar`, `DESIGN.md`, `bot/prisma/schema.prisma`, `knowledge/area_vernatun/`

---

## 1. Цель и границы

**Mini App (TMA)** — мобильный портал комьюнити внутри Telegram: афиша событий, запись, напоминания в личку, материалы клуба. Заменяет «простыни» анонсов в чате на структурированный UX.

| В scope | Вне scope (v1) |
|---------|----------------|
| Афиша + фильтр по департаментам | Полноценная оплата Club Pass |
| One-tap booking + билет в PM | Админ-панель (CRUD событий — seed + SQL/Prisma Studio) |
| `requestWriteAccess` + напоминание −2ч | Синхронизация с Google Sheets анонсов |
| Hub материалов → доставка в PM | Геймификация XP/карма внутри TMA UI |
| Scaffold Club Pass (модели + заглушка UI) | Отдельный native app |

**Существующий бот** (`bot/`) не переписывается — расширяется: новые Prisma-модели, internal API, cron напоминаний, PM-уведомления.

---

## 2. Выбор стека

| Слой | Решение | Почему |
|------|---------|--------|
| Frontend | **Next.js 15** (App Router) + React 19 + TypeScript | Server Actions, API Routes, Vercel deploy из ТЗ |
| UI | Tailwind CSS, shadcn/ui, Lucide, Framer Motion | DESIGN.md, mobile-first |
| TMA SDK | `@telegram-apps/sdk-react` | Официальный стек Bot API 7+ |
| Backend TMA | Next.js Route Handlers + Server Actions | Один деплой с фронтом |
| ORM / DB | **Prisma + PostgreSQL** (общая БД с ботом) | Уже в проде на VPS |
| Bot engine | **Telegraf** (существующий) | PM, reminders, Menu Button |
| Auth | Валидация `initData` на каждом запросе | Без JWT-сессий |

**Папка приложения:** `miniapp/` (корень репозитория).

**Схема БД:** расширение `bot/prisma/schema.prisma` — единый источник правды. `miniapp` импортирует `@prisma/client` после `prisma generate` из `bot/`.

---

## 3. Компонентная карта

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         Telegram Client                                  │
│  ┌──────────────┐    ┌─────────────────┐    ┌──────────────────────┐  │
│  │ Channel post │    │ Bot Menu Button │    │ Inline WebApp button │  │
│  │  ?startapp=  │    │   (BotFather)   │    │   в постах канала    │  │
│  └──────┬───────┘    └────────┬────────┘    └──────────┬───────────┘  │
│         │                     │                         │              │
│         └─────────────────────┼─────────────────────────┘              │
│                               ▼                                        │
│                    ┌──────────────────────┐                              │
│                    │   miniapp/ (TMA)   │                              │
│                    │  React + TMA SDK   │                              │
│                    └──────────┬─────────┘                              │
└───────────────────────────────┼────────────────────────────────────────┘
                                │ initData (header)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│              miniapp/ — Next.js Server                                   │
│  ┌─────────────────┐  ┌──────────────────┐  ┌─────────────────────┐ │
│  │ validateInitData│  │ Server Actions   │  │ Route Handlers      │ │
│  │ (HMAC bot token)│  │ book / remind    │  │ GET /api/events …   │ │
│  └────────┬────────┘  └────────┬─────────┘  └──────────┬──────────┘ │
└───────────┼────────────────────┼─────────────────────────┼────────────┘
            │                    │                         │
            ▼                    ▼                         ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                    PostgreSQL (shared)                                   │
│   users · departments · events · bookings · materials · club_passes    │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │
            ┌───────────────────┼───────────────────┐
            ▼                   ▼                   ▼
┌───────────────────┐ ┌─────────────────┐ ┌──────────────────────────┐
│ bot/ Telegraf     │ │ Reminder cron   │ │ Internal dispatch API    │
│ write_access hook │ │ (−2h events)    │ │ POST ticket/material PM  │
│ Menu Button setup │ │ node-cron / set │ │ X-Internal-Secret        │
└───────────────────┘ └─────────────────┘ └──────────────────────────┘
```

---

## 4. Потоки данных

### 4.1 Открытие TMA

1. Пользователь открывает TMA (Menu Button / deep link `t.me/bot/app?startapp=event_<id>`).
2. Клиент: `WebApp.ready()` → `expand()` → sync `themeParams` → CSS variables.
3. Каждый API-запрос: заголовок `Authorization: tma <initDataRaw>`.
4. Сервер: `validateInitData()` → `upsertUserFromTelegram()` → бизнес-логика.

### 4.2 Просмотр афиши

```
GET /api/departments
GET /api/events?department=<slug>&from=<iso>&status=published
```

Ответ включает `_count.bookings` (confirmed) для live-счётчика мест.

### 4.3 Запись на событие

```
User → EventDetail → [Записаться]
  → check writeAccessGranted (User + Telegram)
  → if false: PrePermissionModal → requestWriteAccess()
  → POST /api/bookings { eventId }
  → DB transaction (capacity check)
  → POST bot internal /internal/notify-booking
  → Bot sends PM with ticket_code
```

### 4.4 Напоминание за 2 часа

```
User → [Напомнить за 2 часа]
  → same write_access flow if needed
  → PATCH /api/bookings/:id { reminderEnabled: true }
  → Bot cron каждые 5 мин:
       events WHERE start_at - 2h <= now < start_at - 2h + 5m
       AND booking.reminder_sent = false
       → send PM → reminder_sent = true
```

### 4.5 Материалы (lead-magnet)

```
GET /api/materials?department=<slug>
User → [Получить в Telegram]
  → write_access if needed
  → POST /api/materials/:slug/deliver
  → tag user interest (UserTag)
  → bot PM: document/link
```

---

## 5. Модели данных (Prisma)

Расширение `bot/prisma/schema.prisma`. Существующая модель `User` — **не ломать** поля XP/кармы.

### 5.1 User (расширение)

```prisma
enum UserRole {
  member
  moderator
  admin
}

model User {
  // … существующие поля (tgId, xp, karma, …)

  /// TMA: разрешена ли переписка боту (кэш после requestWriteAccess / webhook)
  writeAccessGranted Boolean   @default(false) @map("write_access_granted")
  writeAccessAt      DateTime? @map("write_access_at")

  role UserRole @default(member)

  bookings     Booking[]
  userTags     UserTag[]
  clubPasses   ClubPass[]

  @@map("users")
}
```

### 5.2 Department

```prisma
model Department {
  id        String   @id @default(cuid())
  slug      String   @unique  // conversation, volleyball, dance, petanque, special
  title     String
  icon      String   // emoji или lucide icon name
  sortOrder Int      @default(0) @map("sort_order")
  isActive  Boolean  @default(true) @map("is_active")

  events    Event[]
  materials Material[]

  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@map("departments")
}
```

**Seed slugs:**

| slug | title |
|------|-------|
| `conversation` | Разговорный клуб |
| `volleyball` | Волейбол |
| `dance` | Танцы |
| `petanque` | Петанк / Ракеточный |
| `special` | Спецпроекты |

### 5.3 Event

```prisma
enum EventStatus {
  draft
  published
  cancelled
  completed
}

model Event {
  id           String      @id @default(cuid())
  title        String
  departmentId String      @map("department_id")
  startAt      DateTime    @map("start_at")
  endAt        DateTime?   @map("end_at")
  location     String
  maxCapacity  Int         @map("max_capacity")
  price        Int         @default(0)  // копейки/драм, 0 = бесплатно
  description  String      @db.Text
  status       EventStatus @default(draft)
  coverImageUrl String?    @map("cover_image_url")

  department Department @relation(fields: [departmentId], references: [id])
  bookings   Booking[]

  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@index([status, startAt])
  @@index([departmentId, startAt])
  @@map("events")
}
```

### 5.4 Booking

```prisma
enum BookingStatus {
  confirmed
  cancelled
  waitlist
}

model Booking {
  id            String        @id @default(cuid())
  userId        String        @map("user_id")
  eventId       String        @map("event_id")
  status        BookingStatus @default(confirmed)
  ticketCode    String        @unique @map("ticket_code")  // VNT-XXXXXX
  reminderEnabled Boolean     @default(false) @map("reminder_enabled")
  reminderSent  Boolean       @default(false) @map("reminder_sent")
  cancelledAt   DateTime?     @map("cancelled_at")

  user  User  @relation(fields: [userId], references: [id], onDelete: Cascade)
  event Event @relation(fields: [eventId], references: [id], onDelete: Cascade)

  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@unique([userId, eventId])  // одна активная запись на событие
  @@index([eventId, status])
  @@index([reminderEnabled, reminderSent])
  @@map("bookings")
}
```

### 5.5 Material

```prisma
model Material {
  id           String  @id @default(cuid())
  title        String
  slug         String  @unique
  description  String? @db.Text
  fileUrl      String? @map("file_url")      // CDN / static
  telegramFileId String? @map("telegram_file_id")  // если файл уже в TG
  departmentId String? @map("department_id")
  isActive     Boolean @default(true) @map("is_active")
  sortOrder    Int     @default(0) @map("sort_order")

  department Department? @relation(fields: [departmentId], references: [id])

  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@map("materials")
}
```

### 5.6 UserTag (интересы / lead-magnet)

```prisma
model UserTag {
  id     String @id @default(cuid())
  userId String @map("user_id")
  tag    String // material slug или department slug

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  createdAt DateTime @default(now()) @map("created_at")

  @@unique([userId, tag])
  @@map("user_tags")
}
```

### 5.7 ClubPass (scaffold)

```prisma
enum ClubPassStatus {
  inactive
  active
  expired
}

model ClubPass {
  id        String         @id @default(cuid())
  userId    String         @map("user_id")
  status    ClubPassStatus @default(inactive)
  validFrom DateTime?      @map("valid_from")
  validTo   DateTime?      @map("valid_to")
  /// Заглушка под будущий payment_provider_id
  externalPaymentId String? @map("external_payment_id")

  user User @relation(fields: [userId], references: [id], onDelete: Cascade)

  createdAt DateTime @default(now()) @map("created_at")
  updatedAt DateTime @updatedAt @map("updated_at")

  @@index([userId, status])
  @@map("club_passes")
}
```

---

## 6. Безопасность и Telegram Auth

### 6.1 validateInitData

```typescript
// miniapp/src/lib/telegram/validate-init-data.ts
// Алгоритм: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app

interface ValidatedInitData {
  user: { id: number; username?: string; first_name: string; last_name?: string };
  authDate: number;
  queryId?: string;
  startParam?: string;  // event_<id> из deep link
}

function validateInitData(raw: string, botToken: string): ValidatedInitData | null
```

**Правила:**

1. Парсинг URLSearchParams из `initData`.
2. Извлечь `hash`, остальные поля — `data_check_string` (sorted `key=value`, `\n`).
3. `secret_key = HMAC_SHA256("WebAppData", bot_token)`.
4. `calculated_hash = HMAC_SHA256(data_check_string, secret_key)` — сравнить с `hash` (timing-safe).
5. Отклонить если `auth_date` старше **86400** секунд (24h).
6. `user` — JSON.parse после валидации.

### 6.2 Middleware

Все `/api/*` (кроме `GET /api/health`): обязательный заголовок `Authorization: tma <rawInitData>`.

Server Actions: `initData` передаётся первым аргументом или через `headers()`.

### 6.3 Internal Bot API

```
POST /internal/notify-booking
POST /internal/deliver-material
Header: X-Internal-Secret: <BOT_INTERNAL_SECRET>
```

Слушает только `bot/` на localhost или private network. В prod — тот же VPS, порт не публичный (127.0.0.1).

### 6.4 Роли

| role | Права |
|------|-------|
| `member` | read events/materials, own bookings |
| `moderator` | + будущий admin API |
| `admin` | полный CRUD (v2) |

v1: события через seed/migration, не через TMA UI.

---

## 7. State Machine: requestWriteAccess

```
                    ┌─────────────┐
                    │   IDLE      │
                    └──────┬──────┘
                           │ tap CTA (book / remind / material)
                           ▼
              ┌────────────────────────┐
              │ check writeAccessGranted│
              └────────────┬───────────┘
                     yes   │   no
              ┌────────────┴────────────┐
              ▼                         ▼
     ┌────────────────┐    ┌──────────────────────┐
     │ PROCEED_ACTION │    │ SHOW_PRE_PERMISSION  │
     └────────────────┘    │ MODAL (объяснение)   │
                           └──────────┬───────────┘
                                      │ user confirms
                                      ▼
                           ┌──────────────────────┐
                           │ requestWriteAccess() │
                           └──────────┬───────────┘
                                 granted │ denied
                           ┌────────────┴────────────┐
                           ▼                         ▼
                  ┌────────────────┐        ┌───────────────┐
                  │ PATCH user DB  │        │ SHOW_TOAST    │
                  │ write_access=T │        │ «нужен доступ»│
                  └───────┬────────┘        └───────────────┘
                          ▼
                  ┌────────────────┐
                  │ PROCEED_ACTION │
                  └────────────────┘
```

**Bot side:** обработчик `message_write_access_allowed` (Bot API update) → `users.write_access_granted = true`.

---

## 8. API Specification

Базовый URL: `https://<tma-host>/api` (dev: `http://localhost:3000/api`).

Общий формат ошибок:

```json
{ "error": { "code": "CAPACITY_FULL", "message": "Мест больше нет" } }
```

| Code | HTTP |
|------|------|
| `UNAUTHORIZED` | 401 |
| `FORBIDDEN` | 403 |
| `NOT_FOUND` | 404 |
| `CAPACITY_FULL` | 409 |
| `ALREADY_BOOKED` | 409 |
| `VALIDATION_ERROR` | 422 |

---

### GET /api/health

Без auth. `{ "ok": true, "version": "0.1.0" }`

---

### GET /api/me

**Response 200:**

```json
{
  "id": "cuid",
  "tgId": "123456789",
  "username": "ivan",
  "displayName": "Иван",
  "writeAccessGranted": true,
  "role": "member",
  "xp": 120,
  "karma": 5
}
```

---

### GET /api/departments

**Response 200:**

```json
{
  "departments": [
    { "slug": "conversation", "title": "Разговорный клуб", "icon": "💬", "eventCount": 3 }
  ]
}
```

---

### GET /api/events

**Query:** `department?`, `from?` (ISO), `to?` (ISO), `status=published` (default)

**Response 200:**

```json
{
  "events": [
    {
      "id": "cuid",
      "title": "Разговорный клуб — тема недели",
      "department": { "slug": "conversation", "title": "…", "icon": "💬" },
      "startAt": "2026-09-15T18:00:00.000Z",
      "location": "ул. Пример, 1",
      "maxCapacity": 20,
      "bookedCount": 12,
      "spotsLeft": 8,
      "price": 0,
      "status": "published",
      "coverImageUrl": null
    }
  ]
}
```

---

### GET /api/events/:id

Полный `description` + флаг `userBooking` (если текущий пользователь записан).

---

### POST /api/bookings

**Body:** `{ "eventId": "cuid" }`

**Response 201:**

```json
{
  "booking": {
    "id": "cuid",
    "ticketCode": "VNT-A3K9F2",
    "status": "confirmed",
    "reminderEnabled": false,
    "event": { "id": "…", "title": "…", "startAt": "…" }
  }
}
```

**Логика:** транзакция Prisma — `COUNT(confirmed) < maxCapacity`, иначе 409. Генерация `ticketCode`: `VNT-` + 6 alphanumeric uppercase.

---

### PATCH /api/bookings/:id

**Body:** `{ "reminderEnabled": true }` или `{ "status": "cancelled" }`

---

### GET /api/materials

**Query:** `department?`

**Response 200:** `{ "materials": [{ "slug", "title", "description", "department" }] }`

---

### POST /api/materials/:slug/deliver

**Response 200:** `{ "delivered": true, "message": "Материал отправлен в личные сообщения" }`

---

### GET /api/club-pass (scaffold)

**Response 200:**

```json
{
  "clubPass": { "status": "inactive", "validTo": null },
  "comingSoon": true
}
```

---

## 9. Структура `miniapp/`

```
miniapp/
├── package.json
├── next.config.ts
├── tailwind.config.ts
├── tsconfig.json
├── .env.local.example
├── public/
├── prisma/                    # symlink или script → ../bot/prisma
└── src/
    ├── app/
    │   ├── layout.tsx         # TelegramProvider, fonts
    │   ├── page.tsx           # Афиша (главная)
    │   ├── materials/page.tsx
    │   ├── club-pass/page.tsx # scaffold
    │   └── api/               # Route Handlers (дубль actions при необходимости)
    ├── components/
    │   ├── layout/Header.tsx
    │   ├── events/EventCard.tsx
    │   ├── events/EventDetailSheet.tsx
    │   ├── events/DepartmentChips.tsx
    │   ├── auth/WriteAccessModal.tsx
    │   └── ui/                # shadcn
    ├── lib/
    │   ├── telegram/
    │   │   ├── validate-init-data.ts
    │   │   ├── provider.tsx
    │   │   └── mock-webapp.ts
    │   ├── db.ts              # Prisma singleton
    │   ├── booking.ts
    │   └── bot-dispatch.ts    # fetch internal bot API
    └── hooks/
        ├── useHaptic.ts
        └── useWriteAccess.ts
```

---

## 10. Интеграция с `bot/`

### 10.1 Новые модули в боте

```
bot/src/miniapp/
├── internalServer.ts      # express/fastify или telegraf webhook sidecar
├── notifyBooking.ts       # PM с билетом
├── deliverMaterial.ts     # PM с файлом/ссылкой
├── reminderCron.ts        # −2h напоминания
└── writeAccessHandler.ts  # message_write_access_allowed
```

### 10.2 Menu Button

BotFather → `/setmenubutton` → URL prod TMA (Vercel).

### 10.3 Deep links в постах канала

Кнопка Web App: `https://t.me/<bot_username>/app?startapp=event_<eventId>`  
TMA читает `startParam` → открывает EventDetail.

### 10.4 Переменные окружения

| Переменная | Где | Назначение |
|------------|-----|------------|
| `DATABASE_URL` | bot + miniapp | общая PostgreSQL |
| `BOT_TOKEN` | bot + miniapp | initData HMAC |
| `BOT_INTERNAL_SECRET` | bot + miniapp | internal API |
| `TMA_PUBLIC_URL` | bot | ссылки в PM |
| `MINIAPP_INTERNAL_URL` | bot | `http://127.0.0.1:3000` на VPS при colocation |

---

## 11. Деплой

| Компонент | Среда | Способ |
|-----------|-------|--------|
| `miniapp/` | Preview / Prod | **Vercel** (HTTPS обязателен для TMA) |
| `bot/` | VPS | `scripts/restart-bot.ps1` (существующий) |
| Dev TMA в Telegram | Local | ngrok / localtunnel → BotFather test URL |

**Порядок prod:** Клиент «согласовано» на localhost → Vercel deploy → BotFather Menu Button → smoke в реальном TMA.

---

## 12. Нефункциональные требования

- **Mobile-first:** 360–430px width, safe-area, no horizontal scroll.
- **Performance:** LCP < 2.5s на 4G; lazy images.
- **A11y:** контраст AA, focus states на chips/кнопках.
- **Idempotency:** повторный POST booking → 409 `ALREADY_BOOKED`, не дубль.
- **Timezone:** хранение UTC, отображение `Europe/Moscow` в UI.

---

## 13. Связь с циклом Клиент ↔ Оркестратор

| Артефакт | Путь |
|----------|------|
| Тикеты приёмки | `memory/tickets/C-*` |
| Chain исполнения | `memory/tickets/C-*/chain.md` |
| Guards регрессии | `memory/tickets/C-*/guards.md` + `client-review/regression-guards.md` |
| План реализации | `DEV_PLAN.md` |

Архитекторная фаза **закрыта** этим документом. Следующий шаг — исполнение `DEV_PLAN.md` по волнам Оркестратора.
