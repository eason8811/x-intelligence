ALTER TABLE "app_rate_limit" ADD COLUMN "id" text DEFAULT gen_random_uuid()::text NOT NULL;--> statement-breakpoint
ALTER TABLE "app_rate_limit" ADD CONSTRAINT "app_rate_limit_key_unique" UNIQUE("key");--> statement-breakpoint
ALTER TABLE "app_rate_limit" DROP CONSTRAINT "app_rate_limit_pkey";--> statement-breakpoint
ALTER TABLE "app_rate_limit" ADD CONSTRAINT "app_rate_limit_pkey" PRIMARY KEY("id");
