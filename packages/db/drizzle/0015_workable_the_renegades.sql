/*
    Unfortunately in current drizzle-kit version we can't automatically get name for primary key.
    We are working on making it available!

    Meanwhile you can:
        1. Check pk name in your database, by running
            SELECT constraint_name FROM information_schema.table_constraints
            WHERE table_schema = 'public'
                AND table_name = 'collection_schedule'
                AND constraint_type = 'PRIMARY KEY';
        2. Uncomment code below and paste pk name manually

    Hope to release this update as soon as possible
*/

ALTER TABLE "collection_schedule" ADD COLUMN "id" uuid DEFAULT gen_random_uuid() NOT NULL;--> statement-breakpoint
ALTER TABLE "collection_schedule" DROP CONSTRAINT "collection_schedule_pkey";--> statement-breakpoint
ALTER TABLE "collection_schedule" ADD CONSTRAINT "collection_schedule_pkey" PRIMARY KEY("id");--> statement-breakpoint
CREATE INDEX "collection_schedule_account_idx" ON "collection_schedule" USING btree ("x_account_id");
