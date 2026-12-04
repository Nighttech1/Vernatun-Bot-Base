CREATE TABLE "meeting_format_photos" (
    "id" UUID NOT NULL,
    "format_slug" TEXT NOT NULL,
    "telegram_file_key" TEXT NOT NULL,
    "image" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meeting_format_photos_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "meeting_format_photos_format_slug_telegram_file_key_key"
    ON "meeting_format_photos"("format_slug", "telegram_file_key");
CREATE INDEX "meeting_format_photos_format_slug_created_at_idx"
    ON "meeting_format_photos"("format_slug", "created_at");
