ALTER TABLE "users" ALTER COLUMN "tuned_station_id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "queue_notice" text;