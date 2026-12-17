ALTER TABLE "station_settings" DROP CONSTRAINT "station_settings_away_grace";--> statement-breakpoint
ALTER TABLE "station_settings" DROP CONSTRAINT "station_settings_away_removal";--> statement-breakpoint
ALTER TABLE "station_settings" DROP CONSTRAINT "station_settings_afk";--> statement-breakpoint
ALTER TABLE "station_settings" DROP CONSTRAINT "station_settings_still_here_answer";--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_away_grace" CHECK ("station_settings"."away_grace_minutes" between 1 and 525600);--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_away_removal" CHECK ("station_settings"."away_removal_minutes" = 0 or "station_settings"."away_removal_minutes" between "station_settings"."away_grace_minutes" and 525600);--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_afk" CHECK ("station_settings"."afk_minutes" = 0 or "station_settings"."afk_minutes" between 10 and 525600);--> statement-breakpoint
ALTER TABLE "station_settings" ADD CONSTRAINT "station_settings_still_here_answer" CHECK ("station_settings"."still_here_answer_minutes" between 1 and 525600);