-- Кэш текста опроса после анонса (генерация ИИ + префлайт / слоты)
ALTER TABLE "content_config"
  ADD COLUMN IF NOT EXISTS "lesson_announce_last_poll_question" TEXT,
  ADD COLUMN IF NOT EXISTS "lesson_announce_last_poll_options_json" JSONB;
