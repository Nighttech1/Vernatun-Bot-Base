-- AlterTable
ALTER TABLE "content_config" ADD COLUMN     "games_route_test_only" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "game_llm_generation_prompt_override" TEXT,
ADD COLUMN     "game_llm_behavior_prompt_override" TEXT,
ADD COLUMN     "game_llm_difficulty_override" VARCHAR(16);
