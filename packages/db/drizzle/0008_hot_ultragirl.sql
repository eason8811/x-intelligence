CREATE TYPE "public"."account_classification_mode" AS ENUM('PENDING', 'FAILED');--> statement-breakpoint
CREATE TYPE "public"."feed_run_kind" AS ENUM('COLLECTION', 'CLASSIFICATION');--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "kind" "feed_run_kind" DEFAULT 'COLLECTION' NOT NULL;--> statement-breakpoint
ALTER TABLE "feed_run" ADD COLUMN "classification_mode" "account_classification_mode";