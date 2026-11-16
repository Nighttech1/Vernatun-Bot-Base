-- AlterTable
ALTER TABLE "content_config" ADD COLUMN "post_prompt_append" TEXT;
ALTER TABLE "content_config" ADD COLUMN "rss_feeds_json" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "content_config" ADD COLUMN "last_auto_post_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "posted_feed_items" (
    "id" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "feed_url" TEXT NOT NULL,
    "title" TEXT,
    "link" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "posted_feed_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "posted_feed_items_dedupe_key_key" ON "posted_feed_items"("dedupe_key");
