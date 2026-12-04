BEGIN;

ALTER TABLE "events" ADD COLUMN "meeting_chat_url" TEXT;

CREATE TABLE "calendar_links" (
    "id" INTEGER NOT NULL,
    "channel_url" TEXT,
    "chat_url" TEXT,
    CONSTRAINT "calendar_links_pkey" PRIMARY KEY ("id")
);

COMMIT;
