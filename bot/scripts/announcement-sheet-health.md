# Проверка активной встречи на VPS

Версия бота: `297e8eec49f7ff6fdf64d8904f5ac74b9c3241b4`.

- Stage: https://github.com/Nighttech1/Vernatun-Bot-Base/actions/runs/45075345480 — TypeScript, offline-тесты чтения/health и регрессии; production не менялся.
- Production: https://github.com/Nighttech1/Vernatun-Bot-Base/actions/runs/45075558651 — DEPLOYMENT_OK, bot PID 3405982, NRestarts=0, worker unchanged/not restarted; резервная копия `/var/backups/vernatun-bot/actions-297e8eec49f7ff6fdf64d8904f5ac74b9c3241b4`.\n- Установка таймера: https://github.com/Nighttech1/Vernatun-Bot-Base/actions/runs/45075735451 — systemd verify PASS, enabled/active, реальная начальная GET-проверка ready в 22:05:43 UTC 22 ноября, PID бота и worker не изменились. Реальные строки signed read_context при подставных часах 24 ноября 20:00 МСК дали ожидаемую остановку из-за пустого места ближайшей встречи. На момент записи плановый запуск таймера ещё не наблюдался; начальная oneshot-проверка выполнена вручную installer-ом.
- Реальный GET до обновления: https://github.com/Nighttech1/Vernatun-Bot-Base/actions/runs/45074365214 — 24.11.26, 20:00, «Успех без выгорания», место заполнено.

`vernatun-announcement-sheet-health.timer` запускает отдельную oneshot-службу через пять минут после предыдущего завершения. Один вызов штатного GET, без повторов, генерации, публикации, записи в таблицу и перезапуска бота. Google может выполнить стандартный HTTP-редирект Apps Script. Таймер не гарантирует пересчёт NOW() в закрытой Google Таблице.

Состояние хранится атомарно в `/var/lib/vernatun-bot-sheet-health/status.json` (файл 0600). Неуспешное чтение заменяет прежний ready; старая тема не остаётся текущей. Журнал содержит только время, ready/attention и код причины, без URL, токенов и примечания. Временная attention при незаполненном месте — штатное завершение oneshot, не ошибка основного бота.

При нажатии «Анонс» истёкшая встреча из cached GET не используется: бот один раз запрашивает реальные строки через существующий подписанный read_context, выбирает ближайшее будущее время по Москве, при совпадении — первую строку. Дословное примечание сохраняется. Если у ближайшей встречи нет места, бот просит заполнить «Место» и не пропускает её ради более поздней встречи. Неуспешный fallback блокирует генерацию, а не возвращает прошлую тему. Этот POST не используется таймером и не изменяет ячейки.

`read_context` с SpreadsheetApp.flush сам по себе не пересчитал NOW() в закрытом документе: реальная проверка https://github.com/Nighttech1/Vernatun-Bot-Base/actions/runs/45074831020. Отдельная почасовая проверка Google Таблицы, согласованная владельцем, обслуживает формулу F2; VPS её не переписывает.

Управление: `systemctl status vernatun-announcement-sheet-health.timer`, `systemctl show vernatun-announcement-sheet-health.service -p Result -p ExecMainStatus`, `journalctl -u vernatun-announcement-sheet-health.service`. Для отключения только проверки: `systemctl disable --now vernatun-announcement-sheet-health.timer`; основной бот продолжает работать.

Архитектурный контекст проверил границы и схему запуска; отдельный тестировщик независимо выполнил проверки выбора/кэша/примечания/ошибок и проверил unit/workflow. Реальное будущее переключение 24 ноября здесь не заявляется: граничные часы в тестах подставные.
