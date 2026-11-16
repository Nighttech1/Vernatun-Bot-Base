-- Режим генерации ИИ-викторин по материалу: 1 — как раньше; 2 — слово на армянском, варианты на русском; 3 — слово на русском, варианты на армянском.
ALTER TABLE "content_config" ADD COLUMN "quiz_generation_format" INTEGER NOT NULL DEFAULT 1;
