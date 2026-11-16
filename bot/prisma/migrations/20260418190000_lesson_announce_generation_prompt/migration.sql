-- AlterTable: полная системная инструкция ИИ для /lesson_announce (null = встроенный промт).
ALTER TABLE "content_config" ADD COLUMN "lesson_announce_generation_system_prompt" TEXT;
