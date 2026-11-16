-- CreateTable
CREATE TABLE "rss_smm_filter_skips" (
    "dedupe_key" VARCHAR(64) NOT NULL,
    "skipped_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rss_smm_filter_skips_pkey" PRIMARY KEY ("dedupe_key")
);
