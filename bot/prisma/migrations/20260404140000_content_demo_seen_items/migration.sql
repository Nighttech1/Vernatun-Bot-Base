-- CreateTable
CREATE TABLE "content_demo_seen_items" (
    "dedupe_key" VARCHAR(64) NOT NULL,
    "seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_demo_seen_items_pkey" PRIMARY KEY ("dedupe_key")
);
