# DESIGN.md — канон визуала Telegram Mini App «Вернатун»

Этот файл **побеждает** любые скиллы генерации UI.  
Источник: `Tasks/Miniweb calendar`, бренд клуба Вернатун.

## 1. Позиционирование

- **Продукт:** Telegram Mini App — портал комьюнити (афиша, запись, материалы, Club Pass scaffold).
- **Ощущение:** тёмный luxury editorial (Linear / Apple), не SaaS-дашборд и не «AI-фиолетовый» шаблон.
- **Референсы:** Linear app, Apple Human Interface (dark), editorial event posters.

## 2. Цвет

| Токен | Значение | Роль |
|-------|----------|------|
| `--bg` | `#121316` – `#1A1C20` | холст, matte graphite |
| `--bg-elev` | `rgba(255,255,255,0.04)` | glass-карточки |
| `--ink` | `#F5F5F7` | основной текст |
| `--ink-mute` | `rgba(245,245,247,0.65)` | вторичный |
| `--line` | `rgba(255,255,255,0.08)` | hairline border карточек |
| `--accent` | `#C86446` / `#D35A38` | CTA, terracotta |
| `--accent-gold` | `#D4A359` | Sand Gold, акценты |
| `--accent-ink` | `#FFFFFF` | текст на CTA |

Запрет: чистый `#000` + `#fff` как единственная пара; фиолетовые AI-градиенты; neumorphism.

## 3. Тип

| Роль | Семейство | Вес | Примечание |
|------|-----------|-----|------------|
| Display | Inter / SF Pro Display | 600–700 | заголовки событий |
| Body | Inter | 400–500 | описания, фильтры |
| Mono / figures | tabular nums | | счётчик мест, цена |

Максимум два семейства. Mobile-first: базовый размер body ≥ 15px.

## 4. Компоненты TMA

- **Карточки событий:** glassmorphism (`--bg-elev` + `--line`), скругление 12–16px.
- **Фильтры департаментов:** chips/tabs — Разговорный клуб, Волейбол, Танцы, Петанк/Ракеточный, Спецпроекты.
- **CTA:** «Записаться», «Напомнить за 2 часа» — terracotta, haptic on tap.
- **Viewport:** `Telegram.WebApp.expand()`, sync `themeParams`, safe-area insets.

## 5. Сетка и ритм

- База **8px**
- Ширина контента: 100% viewport TMA (max ~430px логически)
- Вертикаль секций: 16 / 24 / 32 (компактнее десктоп-сайта)

## 6. Motion

- Микро 120–200ms (кнопки, chips)
- Модалки 220–320ms (Framer Motion)
- Haptic: `Telegram.WebApp.HapticFeedback` на интерактиве
- `prefers-reduced-motion` — без лишних scrub-анимаций

## 7. 3D / WebGL

**Нет.** Только 2D UI + Framer Motion.

## 8. Аудит перед сдачей (Клиент)

- [ ] Скрин **390×844** (iPhone) и **360×800** (Android)
- [ ] Контраст AA на тексте на `--bg`
- [ ] Нет slop-паттернов (`plugins/frontend/anti_slop_scan.py`)
- [ ] Lighthouse mobile: LCP, CLS
- [ ] Mock Telegram env в dev + реальный TMA через HTTPS tunnel
