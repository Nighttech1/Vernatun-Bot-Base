ALTER TABLE "content_config"
  ADD COLUMN IF NOT EXISTS "week_words_list_json" JSONB;
