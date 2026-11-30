CREATE TYPE "public"."skip_kind" AS ENUM('requester', 'moderator', 'vote', 'rule');--> statement-breakpoint
ALTER TABLE "queue_items" ADD COLUMN "skipped_by" "skip_kind";--> statement-breakpoint
ALTER TABLE "queue_items" ADD COLUMN "skipped_by_user_id" uuid;--> statement-breakpoint
ALTER TABLE "queue_items" ADD CONSTRAINT "queue_items_skipped_by_user_id_users_id_fk" FOREIGN KEY ("skipped_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "queue_items_station_finished_index" ON "queue_items" USING btree ("station_id","finished_at") WHERE "queue_items"."status" in ('played', 'skipped');