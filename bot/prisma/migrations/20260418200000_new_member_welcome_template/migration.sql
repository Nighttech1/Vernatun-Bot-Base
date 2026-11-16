-- AlterTable: HTML-шаблон приветствия нового участника; пусто = встроенный текст бота.
ALTER TABLE "content_config" ADD COLUMN "new_member_welcome_message_override" TEXT;
