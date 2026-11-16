-- Quiz: optional disable DB fallback when no material
ALTER TABLE "content_config" ADD COLUMN "quiz_allow_db_fallback" BOOLEAN NOT NULL DEFAULT true;

-- Word-on-image cards (admin)
ALTER TABLE "content_config" ADD COLUMN "word_card_example_mime" VARCHAR(32);
ALTER TABLE "content_config" ADD COLUMN "word_card_example_image" BYTEA;
ALTER TABLE "content_config" ADD COLUMN "word_card_draft_mime" VARCHAR(32);
ALTER TABLE "content_config" ADD COLUMN "word_card_draft_image" BYTEA;

CREATE TABLE "word_card_base_backgrounds" (
    "id" TEXT NOT NULL,
    "mime" VARCHAR(32) NOT NULL,
    "image" BYTEA NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "word_card_base_backgrounds_pkey" PRIMARY KEY ("id")
);
