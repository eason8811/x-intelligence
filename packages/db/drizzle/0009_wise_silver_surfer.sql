CREATE TABLE "collection_schedule" (
	"x_account_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"cron_expression" text DEFAULT '*/30 * * * *' NOT NULL,
	"time_zone" text DEFAULT 'UTC' NOT NULL,
	"target_count" integer DEFAULT 20 NOT NULL,
	"classification_target_count" integer DEFAULT 0 NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_schedule_target_count_range" CHECK ("collection_schedule"."target_count" BETWEEN 1 AND 60),
	CONSTRAINT "collection_schedule_classification_count_range" CHECK ("collection_schedule"."classification_target_count" BETWEEN 0 AND 25),
	CONSTRAINT "collection_schedule_cron_timezone_nonempty" CHECK (length(trim("collection_schedule"."cron_expression")) > 0 AND length(trim("collection_schedule"."time_zone")) > 0),
	CONSTRAINT "collection_schedule_next_run_state" CHECK (("collection_schedule"."enabled" = false) OR "collection_schedule"."next_run_at" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "app_user" ADD COLUMN "last_scheduled_collection_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_target_count" integer;--> statement-breakpoint
ALTER TABLE "post_classification_attempt" ADD COLUMN "user_id" text;--> statement-breakpoint
ALTER TABLE "post_classification_attempt" ADD COLUMN "x_account_id" text;--> statement-breakpoint
ALTER TABLE "collection_schedule" ADD CONSTRAINT "collection_schedule_x_account_id_x_account_id_fk" FOREIGN KEY ("x_account_id") REFERENCES "public"."x_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_schedule" ADD CONSTRAINT "collection_schedule_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "collection_schedule_due_idx" ON "collection_schedule" USING btree ("enabled","next_run_at");--> statement-breakpoint
CREATE INDEX "collection_schedule_user_idx" ON "collection_schedule" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "post_classification_attempt" ADD CONSTRAINT "post_classification_attempt_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_classification_attempt" ADD CONSTRAINT "post_classification_attempt_x_account_id_x_account_id_fk" FOREIGN KEY ("x_account_id") REFERENCES "public"."x_account"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "post_classification_attempt_user_started_idx" ON "post_classification_attempt" USING btree ("user_id","started_at");--> statement-breakpoint
ALTER TABLE "feed_run" ADD CONSTRAINT "feed_run_classification_target_range" CHECK ("feed_run"."classification_target_count" IS NULL OR "feed_run"."classification_target_count" BETWEEN 0 AND 25);