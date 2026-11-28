ALTER TABLE "moderation_actions" DROP CONSTRAINT "moderation_actions_queue_item_id_queue_items_id_fk";
--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_queue_item_id_queue_items_id_fk" FOREIGN KEY ("queue_item_id") REFERENCES "public"."queue_items"("id") ON DELETE set null ON UPDATE no action;