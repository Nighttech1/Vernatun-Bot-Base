# Assets для модулей префлайта

- `backgrounds_mod1/` — фоны для **анонсов** (модуль 1). JPG/PNG/WebP.
- `backgrounds_mod2/` — фоны для **учебных карточек** (модуль 2).
- `templates/logo.png` — логотип клуба для постера анонса (верх по центру, ~200px). Fallback: `logo/vernatun-logo.png`.
- `fonts/bodoni.ttf` — шрифт всех текстов на постере модуля 1.
- `templates/vocab_frame.png` — опциональная рамка для карточки слов (модуль 2).

Если файлов нет, бот рисует однотонный фон программно (sharp).

- `logo/vernatun-logo.png` — логотип клуба с прозрачным фоном (правый верх анонса). Готовится из `logo/logo.jpg` в корне репозитория: `npm run assets:prepare`.

Пересобрать фоны из папки `announce pictures`: `npm run assets:prepare` (в папке `bot/`).

Список фонов — в `data/backgrounds.csv` (`module` = `mod1` или `mod2`).
