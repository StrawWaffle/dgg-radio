CREATE TYPE "public"."playlist_kind" AS ENUM('user', 'liked');--> statement-breakpoint
DROP INDEX "playlists_owner_name_lower_unique";--> statement-breakpoint
ALTER TABLE "playlists" ADD COLUMN "kind" "playlist_kind" DEFAULT 'user' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "playlists_owner_liked_unique" ON "playlists" USING btree ("owner_user_id") WHERE "playlists"."kind" = 'liked';--> statement-breakpoint
CREATE UNIQUE INDEX "playlists_owner_name_lower_unique" ON "playlists" USING btree ("owner_user_id",lower("name")) WHERE "playlists"."kind" = 'user';