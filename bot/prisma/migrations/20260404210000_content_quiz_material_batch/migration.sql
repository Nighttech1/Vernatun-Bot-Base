-- AlterTable
ALTER TABLE "content_config" ADD COLUMN "last_quiz_content_material" TEXT,
ADD COLUMN "quiz_batch_last_count" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN "quiz_batch_last_interval_minutes" INTEGER NOT NULL DEFAULT 0;
