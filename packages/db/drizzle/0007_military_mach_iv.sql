CREATE TYPE "public"."collection_phase" AS ENUM('COLLECTING', 'CLASSIFYING', 'COMPLETED');--> statement-breakpoint
CREATE TABLE "collection_account_lock" (
	"x_account_id" text PRIMARY KEY NOT NULL,
	"feed_run_id" uuid NOT NULL,
	"lease_expires_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_account_lock_feed_run_id_unique" UNIQUE("feed_run_id")
);
--> statement-breakpoint
ALTER TABLE "feed_run" DROP CONSTRAINT "feed_run_counts_nonnegative";--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "phase" "collection_phase" DEFAULT 'COLLECTING' NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classify_after_collection" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_claimed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_processed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_succeeded" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_failed" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_failure_reasons" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_error_code" text;--> statement-breakpoint
UPDATE "feed_run" SET "phase" = 'COMPLETED' WHERE "status" <> 'RUNNING';--> statement-breakpoint
ALTER TABLE "collection_account_lock" ADD CONSTRAINT "collection_account_lock_x_account_id_x_account_id_fk" FOREIGN KEY ("x_account_id") REFERENCES "public"."x_account"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_account_lock" ADD CONSTRAINT "collection_account_lock_feed_run_id_feed_run_id_fk" FOREIGN KEY ("feed_run_id") REFERENCES "public"."feed_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feed_run" ADD CONSTRAINT "feed_run_counts_nonnegative" CHECK ("feed_run"."target_count" > 0 AND "feed_run"."collected_count" >= 0 AND "feed_run"."scroll_count" >= 0 AND "feed_run"."classification_claimed" >= 0 AND "feed_run"."classification_processed" >= 0 AND "feed_run"."classification_succeeded" >= 0 AND "feed_run"."classification_failed" >= 0);
