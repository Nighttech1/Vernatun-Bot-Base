-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "tg_id" BIGINT NOT NULL,
    "username" TEXT,
    "display_name" TEXT,
    "xp" INTEGER NOT NULL DEFAULT 0,
    "karma" INTEGER NOT NULL DEFAULT 0,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "level" INTEGER NOT NULL DEFAULT 1,
    "last_active_date" TIMESTAMP(3),
    "last_xp_granted_at" TIMESTAMP(3),
    "xp_day_date" DATE,
    "xp_granted_today" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "karma_events" (
    "id" TEXT NOT NULL,
    "to_user_id" TEXT NOT NULL,
    "from_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "karma_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_config" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "posts_per_day" INTEGER NOT NULL DEFAULT 2,
    "weight_news" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "weight_humor" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "weight_discussion" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "weight_language" DOUBLE PRECISION NOT NULL DEFAULT 1,
    "sources_enabled_json" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "content_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "quiz_questions" (
    "id" TEXT NOT NULL,
    "question" TEXT NOT NULL,
    "options_json" JSONB NOT NULL,
    "correct_index" INTEGER NOT NULL,
    "explanation" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "quiz_questions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_tg_id_key" ON "users"("tg_id");

-- CreateIndex
CREATE INDEX "karma_events_to_user_id_from_user_id_created_at_idx" ON "karma_events"("to_user_id", "from_user_id", "created_at");

-- AddForeignKey
ALTER TABLE "karma_events" ADD CONSTRAINT "karma_events_to_user_id_fkey" FOREIGN KEY ("to_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "karma_events" ADD CONSTRAINT "karma_events_from_user_id_fkey" FOREIGN KEY ("from_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
