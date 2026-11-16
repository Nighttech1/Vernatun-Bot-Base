-- Расписание напоминаний по анонсам (ЛС админу); публикация в чат только по /lesson_announce_send
CREATE TABLE "lesson_announce_schedule" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "timezone" TEXT NOT NULL DEFAULT 'Europe/Moscow',
    "reminder_weekdays_json" JSONB NOT NULL DEFAULT '[]',
    "reminder_hour" INTEGER NOT NULL DEFAULT 10,
    "reminder_minute" INTEGER NOT NULL DEFAULT 0,
    "post_weekdays_json" JSONB NOT NULL DEFAULT '[]',
    "post_hour" INTEGER NOT NULL DEFAULT 12,
    "post_minute" INTEGER NOT NULL DEFAULT 0,
    "admin_telegram_user_id" BIGINT,
    "last_reminder_slot_key" VARCHAR(64),
    "last_post_slot_key" VARCHAR(64),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lesson_announce_schedule_pkey" PRIMARY KEY ("id")
);

INSERT INTO "lesson_announce_schedule" ("id", "enabled", "timezone", "reminder_weekdays_json", "reminder_hour", "reminder_minute", "post_weekdays_json", "post_hour", "post_minute", "updated_at")
VALUES (1, false, 'Europe/Moscow', '[]', 10, 0, '[]', 12, 0, CURRENT_TIMESTAMP);
