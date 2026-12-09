CREATE INDEX "legacy_plays_track_index" ON "legacy_plays" USING btree ("provider","provider_media_id");--> statement-breakpoint
CREATE INDEX "queue_items_station_history_index" ON "queue_items" USING btree ("station_id","started_at","id") WHERE "queue_items"."status" in ('played', 'skipped');--> statement-breakpoint
CREATE INDEX "queue_items_history_index" ON "queue_items" USING btree ("started_at","id") WHERE "queue_items"."status" in ('played', 'skipped');--> statement-breakpoint
CREATE INDEX "queue_items_media_index" ON "queue_items" USING btree ("media_id");