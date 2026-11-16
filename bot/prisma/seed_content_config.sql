INSERT INTO content_config (id, posts_per_day, weight_news, weight_humor, weight_discussion, weight_language, sources_enabled_json, updated_at)
VALUES (1, 2, 1, 1, 1, 1, '{}'::jsonb, NOW())
ON CONFLICT (id) DO NOTHING;
