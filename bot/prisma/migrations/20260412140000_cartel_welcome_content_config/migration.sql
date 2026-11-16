-- Текст приветствия для /say_hi и при добавлении бота (перекрывает файл, если не null).
ALTER TABLE "content_config" ADD COLUMN "club_welcome_message_override" TEXT;

-- JSON-массив числовых Telegram user id — «Картель» (настоящие админы для /help и настройки приветствия).
ALTER TABLE "content_config" ADD COLUMN "cartel_admin_tg_ids_json" JSONB NOT NULL DEFAULT '[]';
