ALTER TABLE "users" ALTER COLUMN "tuned_station_id" SET DEFAULT '00000000-0000-4000-8000-000000000001'::uuid;--> statement-breakpoint
-- Null used to mean the main station and now means no station: whoever was
-- on the main station by default stays on it.
UPDATE "users" SET "tuned_station_id" = '00000000-0000-4000-8000-000000000001'::uuid WHERE "tuned_station_id" IS NULL;
