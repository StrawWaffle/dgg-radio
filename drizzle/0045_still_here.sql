ALTER TABLE "station_seats" ADD COLUMN "still_here_asked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "station_settings" ADD COLUMN "afk_minutes" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "station_settings" ADD COLUMN "still_here_answer_minutes" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "station_settings" ADD COLUMN "count_chat_activity" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_active_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_afk" CHECK ("station_settings"."afk_minutes" = 0 or "station_settings"."afk_minutes" between 10 and 240);--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_still_here_answer" CHECK ("station_settings"."still_here_answer_minutes" between 1 and 10);