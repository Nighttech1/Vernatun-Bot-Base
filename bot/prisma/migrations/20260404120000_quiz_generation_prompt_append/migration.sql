-- Дополнительные указания к системному промпту ИИ при генерации викторин из материала (/quiz_prompt_begin).
ALTER TABLE "content_config" ADD COLUMN "quiz_generation_prompt_append" TEXT;
