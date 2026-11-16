-- AlterTable
ALTER TABLE "users" ADD COLUMN "last_message_xp_granted_at" TIMESTAMP(3);
ALTER TABLE "users" ADD COLUMN "pending_rank_title_sync" BOOLEAN NOT NULL DEFAULT false;
