CREATE TABLE "lookup_usage" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"checks" integer DEFAULT 0 NOT NULL,
	"youtube_units" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "lookup_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
ALTER TABLE "lookup_usage" ADD CONSTRAINT "lookup_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lookup_usage_day_index" ON "lookup_usage" USING btree ("day");