-- Режим прослушивания чатов и пауза основного чата (управление из ЛС админом)
ALTER TABLE "content_config" ADD COLUMN IF NOT EXISTS "bot_listen_mode" VARCHAR(16) NOT NULL DEFAULT 'both';
ALTER TABLE "content_config" ADD COLUMN IF NOT EXISTS "main_chat_paused" BOOLEAN NOT NULL DEFAULT false;
