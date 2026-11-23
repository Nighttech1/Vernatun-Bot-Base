# Вернатун — Telegram Mini App

Мобильный портал клуба: афиша, запись, материалы.

## Локальный запуск

```powershell
cd miniapp
cp .env.local.example .env.local   # заполните BOT_TOKEN, DATABASE_URL при необходимости
npm install
npm run dev
```

Откройте [http://127.0.0.1:3000](http://127.0.0.1:3000) — в браузере работает mock Telegram (аватар и имя тестового пользователя).

## Скрипты

| Команда | Описание |
|---------|----------|
| `npm run dev` | Dev-сервер на порту 3000 |
| `npm run build` | Production build |
| `npm run start` | Запуск после build |
| `npm run lint` | ESLint |

## API

- `GET /api/health` → `{ "ok": true, "version": "0.1.0" }`

## Стек

Next.js 16 · React 19 · Tailwind CSS 4 · shadcn/ui · `@telegram-apps/sdk-react` · Framer Motion

Документация: `../ARCHITECTURE.md`, `../DESIGN.md`, `../DEV_PLAN.md`

## Афиша и запись

Установка, ручка живого календаря, правила переноса прежних приглашений и порядок выпуска описаны в [памятке для организатора и администратора](../docs/releases/miniapp-calendar.md). Для проверки записи нужен запуск из Telegram с действительной подписью либо отдельный стенд с тестовым токеном и тестовой PostgreSQL.
