-- AlterTable
ALTER TABLE "content_config" ADD COLUMN "recent_post_norm_hashes_json" JSONB NOT NULL DEFAULT '[]';

-- CreateTable
CREATE TABLE "content_moderation_draft" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "body_text" TEXT NOT NULL,
    "source_kind" TEXT NOT NULL DEFAULT 'demo',
    "rss_dedupe_key" TEXT,
    "rss_feed_url" TEXT,
    "rss_title" TEXT,
    "rss_link" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_moderation_draft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rss_draft_holds" (
    "dedupe_key" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rss_draft_holds_pkey" PRIMARY KEY ("dedupe_key")
);
