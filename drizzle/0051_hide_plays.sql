ALTER TABLE "legacy_plays" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD COLUMN "station_id" uuid;--> statement-breakpoint
ALTER TABLE "queue_items" ADD COLUMN "hidden_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_station_id_stations_id_fk" FOREIGN KEY ("station_id") REFERENCES "public"."stations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "moderation_actions_station_index" ON "moderation_actions" USING btree ("station_id","created_at");--> statement-breakpoint
-- Existing log rows get their station from what they already name: the queue
-- item, a station id in their details, or the home station of the first rule a
-- block went under. Nothing is changed or removed; rows that name none stay null.
UPDATE "moderation_actions" SET "station_id" = "queue_items"."station_id" FROM "queue_items" WHERE "moderation_actions"."queue_item_id" = "queue_items"."id";--> statement-breakpoint
UPDATE "moderation_actions" SET "station_id" = "stations"."id" FROM "stations" WHERE "moderation_actions"."station_id" IS NULL AND "stations"."id"::text = "moderation_actions"."details"->>'stationId';--> statement-breakpoint
UPDATE "moderation_actions" SET "station_id" = "rules"."station_id" FROM "rules" WHERE "moderation_actions"."station_id" IS NULL AND jsonb_typeof("moderation_actions"."details"->'ruleIds') = 'array' AND "rules"."id"::text = "moderation_actions"."details"->'ruleIds'->>0;
