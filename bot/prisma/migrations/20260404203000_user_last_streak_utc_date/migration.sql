-- День UTC, на который уже засчитана серия (ч.10): не дублировать при нескольких начислениях в один день.
ALTER TABLE "users" ADD COLUMN "last_streak_utc_date" DATE;
