-- Доп. получатели напоминаний (создатель по-прежнему из .env)
ALTER TABLE "lesson_announce_schedule"
  ADD COLUMN IF NOT EXISTS "reminder_extra_recipient_tg_ids_json" JSONB NOT NULL DEFAULT '[]';

-- Перенос старого «единственного получателя» в список доп., если он не пустой (не дублируем логику создателя)
UPDATE "lesson_announce_schedule"
SET "reminder_extra_recipient_tg_ids_json" = jsonb_build_array("admin_telegram_user_id")
WHERE "id" = 1
  AND "admin_telegram_user_id" IS NOT NULL
  AND jsonb_array_length(COALESCE("reminder_extra_recipient_tg_ids_json", '[]'::jsonb)) = 0;

ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "timezone";
ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "post_weekdays_json";
ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "post_hour";
ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "post_minute";
ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "admin_telegram_user_id";
ALTER TABLE "lesson_announce_schedule" DROP COLUMN IF EXISTS "last_post_slot_key";
