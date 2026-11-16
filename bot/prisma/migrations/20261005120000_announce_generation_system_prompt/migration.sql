-- AlterTable: системный промпт ИИ для «📋 Анонс» / /draft_post (null = встроенный).
ALTER TABLE "content_config" ADD COLUMN "announce_generation_system_prompt" TEXT;
