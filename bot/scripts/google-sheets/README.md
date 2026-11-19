# Google Sheets: подключение бота

## Актуальное обновление 19 ноября 2026: второй лист «Расписание»

Код v4 подготовлен и проверен, но **существующее Google Web App всё ещё v3,
пока владелец не обновит его развертывание**. Git-коммит и выкладка бота на VPS
не меняют Apps Script автоматически. Текущий редактор Google требует входа
в аккаунт владельца; этот сеанс не получил доступа к авторизованному редактору.

Готовая каноническая сборка: [Code.gs](./Code.gs). Она содержит действующий
`active-meeting-reader.gs`, прежний writer первого листа и новый writer
расписания; `doGet` и `doPost` присутствуют ровно по одному. Полный VM-suite
выполнен также против самого объединённого файла.

**Осталось одно внешнее действие — обновить существующее Web App:**

1. Открыть эту Google Таблицу → **Расширения → Apps Script** под владельцем проекта.
2. Установить подготовленный код, сохранив остальной собственный код проекта.
   Для проекта с отдельными файлами заменить `topics-writer.gs`, добавить
   `events-writer.gs`, а действующий `active-meeting-reader.gs` оставить.
   Либо использовать канонический `Code.gs` вместо этих трёх модулей,
   **не оставляя дублирующие `doGet`/`doPost`**.
3. **Развернуть → Управление развертываниями → изменить существующее
   Web App → Новая версия → Развернуть.** Не создавать другой URL без необходимости.

Существующие Script Properties, включая `VERNATUN_TOPICS_WRITE_SECRET`,
и URL Web App сохранить. Новые SSH-ключи, секреты VPS или ключ Google для
браузера не нужны. После обновления бот использует уже настроенные
`VERNATUN_TOPICS_WRITE_URL`/`VERNATUN_TOPICS_WRITE_SECRET`.

Новые подписанные действия: `events_read`, `events_apply`. Они работают
только с **sheetId `711315998`, именем «Расписание»**, заголовками строки 2:

| A | B | C | D | E | F | G | H | I | J |
|---|---|---|---|---|---|---|---|---|---|
| Дата | Время | Тип мероприятия | Описание | Название | Место | Ссылка | Статус | Изображение | _ID |

Данные начинаются со строки 3. Часовой пояс — Europe/Moscow. Статусы:
«Черновик», «Опубликовано», «Отменено». Заголовки фактической таблицы
подготовлены и проверены; выдуманные события не добавлялись.

Запись ограничена одобренными изменениями: HMAC, блокировка, версия снимка,
стабильные ID, идемпотентность, проверка всего пакета до первой записи,
защита формул и откат контролируемого сбоя. Бот проверяет результат чтением
после записи. Первый лист «Темы встреч» и его прежние действия сохранены.

Публичное чтение сайта независимо от Web App: backend сайта читает **только
публичный второй лист** по CSV, отдаёт только полностью заполненные события
«Опубликовано» и кэширует их 60 секунд. Браузер не получает ключей записи;
обновление обычно видно за 1–2 минуты.

В боте: **«🗓 Расписание»** / `/schedule` → текст или голос (до 90 секунд,
10 МБ) → расшифровка и точное превью → подтверждение. Пока Web App v3,
бот честно сообщает о необходимости подключения, а не изображает успешную запись.
Расшифровка голоса через существующий Polza проверена реальным русским Ogg/Opus
«Привет!»; Telegram-загрузка в этом тесте внедрена, сообщения в Telegram и
записи событий в Google Таблицу не выполнялись.

---

## Фактическое состояние 8 ноября2026
В проекте есть только публичный GET Apps Script с активной встречей. Исходника его `.gs`, пишущего endpoint, Google service-account/OAuth файлов и Google-related env bindings не найдено ни в проекте, ни в проверенных серверных путях. На VPS `/etc/vernatun-bot` содержит только postgres.env; Google credential paths отсутствуют. Проверка читала только имена env keys, не их значения.

Подключённый к Codex Google Drive позволяет редактору чата обновить таблицу сейчас. Это не даёт постоянно работающему Telegram-боту авторизацию Google. После исследования root получил доступ к редактору существующего Apps Script и подключает writer через этот отдельный авторизованный канал. Подготовка и offline tests сами не меняют Google Sheet; факт установки, секретов и deployment фиксирует root отдельно.

## Минимальное подключение
1. Открыть Apps Script существующего Web App, привязанного к таблице Вернатун, и сохранить резервную копию его кода. `topics-writer.gs` добавляет только `doPost` и helpers; существующий `doGet` нужно сохранить. Если `doPost` уже существует, объединить маршруты осознанно, не создавать две одинаковые функции.
2. Создать случайный секрет длиной не менее32символов и сохранить одинаковое значение в Script Properties `VERNATUN_TOPICS_WRITE_SECRET` и защищённом серверном env. Секрет не помещать в исходники, URL или чат.
3. Обновить существующее Web App deployment новой версией, выполняемой от имени владельца таблицы. После этого проверить прежний GET. Для нового deployment сохранить его `/exec` URL в серверном env `VERNATUN_TOPICS_WRITE_URL`; URL и secret являются двумя независимыми настройками.
4. Подключить подготовленный `registerTopicPlanner(bot, prisma, env)` рядом с регистрацией анонсов. Команды доступны только Картелю в личке, работа выполняется в фоне с запретом параллельной операции того же администратора. Сначала проверить HMAC отказ и readback, затем одну согласованную запись, не старые строки.

Команды реализованы в `src/modules/preflightPoster/registerTopicPlanner.ts`, клиент и планировщик — в `topicPlanner.ts`; перед эксплуатацией нужны серверные настройки и wiring. Root выполняет шаги1–3 через авторизованный браузер; секреты Google через Codex connector извлечь нельзя.

- `/topics_fill` — заполнить отсутствующие даты до31декабря2026.
- `/topics_fill 2027-01-31` — указать конечную дату явно; не более60встреч за вызов, прошлые даты не добавляются.
- `/topic_set 2026-11-10 | Цена чужого одобрения` — заменить только тему по дате с compare-and-set и проверкой результата.

Планировщик создаёт вторники с10ноября2026 в20:00 и субботы через14дней от14ноября2026 в15:00. Вторничный адрес берётся из существующей вторничной строки, субботний остаётся пустым. Перед AI читается `read_context` и исключаются уже существующие даты. Если все даты заполнены, генерация и запись не вызываются. Новые темы получает отдельный text-only worker `meeting-topics`; они проверяются на точные даты/количество,3–4слова и отсутствие повторов, затем записываются только в свободные строки и читаются повторно. Команды не публикуют анонсы и не меняют статус активной встречи.

## Протокол
POST `application/json` envelope:

```js
const payload = JSON.stringify({ action: 'fill_empty_rows', rows: [
  { date: '10.11.26', time: '20:00', place: 'Циферблат, 1-я Тверская-Ямская улица, 16/23с1', topic: 'Цена чужого одобрения' }
] });
const timestamp = Date.now();
const requestId = crypto.randomUUID();
const signature = crypto.createHmac('sha256', secret)
  .update(`${timestamp}\n${requestId}\n${payload}`).digest('hex');
const envelope = { version: 1, timestamp, requestId, payload, signature };
```

`replace_topic` payload: `{action:'replace_topic',date:'10.11.26',expectedOldTopic:'Цена чужого одобрения',topic:'Границы личной свободы'}`. Изменяется только колонкаD у единственной совпавшей даты, если старая тема всё ещё совпадает. Иначе conflict. Для смены статуса/примечаний endpoint не предназначен.

Клиент должен проверять JSON `ok`, а не только HTTP status: ContentService возвращает текстовый ответ и для отказов протокола. Повтор после сетевого timeout должен сохранять исходные timestamp/requestId/payload/signature в пределах окна5минут.

`read_context` payload: `{action:'read_context'}`. Возвращает только `{rowNumber,date,time,place,topic}` для существующих дат, с датой ISOYYYY-MM-DD; примечание и статус не выдаёт. HMAC обязателен и для чтения.

Целевая таблица и лист фиксированы в коде. HMAC-SHA256 и окно5минут проверяются до доступа к таблице. ScriptLock защищает проверку и запись; повтор того же requestId/signature возвращает прежний результат10минут. fill_empty_rows не изменяет существующие даты и использует только полностью пустые A:F строки; статусы новых строк пустые. Сначала проверяется весь batch, затем выполняется запись; дубли дат в одном запросе и неверные даты/время отвергаются. Topic3–4слова, формулы запрещены. Семантику «без политики/религии/истории» проверяет генератор тем до обращения к writer.

Проверки из `bot/`: `node scripts/google-sheets/topics-writer-selftest.mjs`, `npx tsx scripts/topic-planner-selftest.ts`, `npm run build`. Они используют локальные fixtures/поддельный transport и не делают реальных Google/API/Telegram записей. Официальные источники: [Web Apps](https://developers.google.com/apps-script/guides/web), [Properties](https://developers.google.com/apps-script/guides/properties), [LockService](https://developers.google.com/apps-script/reference/lock/lock-service).

## Installed connection — 2026-11-08 (supersedes initial preparation status)
Root connected the real existing bound Apps Script via authorized Chrome. Owner personally completed Google's unverified-project authorization screen. Existing WebApp deployment URL retained, version3 installed at21:59 Moscow. Original reader source backup D:/Infinity_server/AppsScript-read-before-20261108.gs. Reader now fixes the spreadsheet ID and Темы встреч tab, preserving existing response shape; deployed source also stored in active-meeting-reader.gs.
Writer HMAC secret is in Google Script Properties and protected server .env; local recovery file D:/Infinity_server/vernatun-topics-writer.secret has restricted ACL. No secret in source or chat. One-time setup helper removed from deployed source. Google writer only targets the specified spreadsheet/tab. Empty-valued formula rows are excluded from free rows.
VPS code includes private Cartel admin commands /topics_fill and /topic_set; entrypoint wiring registered. Initial real signedread/wrongsignature/same-valueCASwrite/readback/no-opfill proofPASS with12futuremeetings unchanged. A final proof after version3 is recorded in the main deployment report.
