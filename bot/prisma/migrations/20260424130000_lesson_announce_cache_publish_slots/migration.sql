-- Кэш последнего анонса для префлайта после отправки и без черновика в памяти
ALTER TABLE "content_config"
  ADD COLUMN IF NOT EXISTS "lesson_announce_last_preview_text" TEXT,
  ADD COLUMN IF NOT EXISTS "lesson_announce_last_preview_file_id" VARCHAR(256);

-- Слоты авто-публикации по календарю
CREATE TABLE IF NOT EXISTS "lesson_announce_publish_slots" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "frozen" BOOLEAN NOT NULL DEFAULT false,
    "slots_json" JSONB NOT NULL DEFAULT '[]',
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_announce_publish_slots_pkey" PRIMARY KEY ("id")
);

INSERT INTO "lesson_announce_publish_slots" ("id", "frozen", "slots_json", "updated_at")
VALUES (1, false, '[]', CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
