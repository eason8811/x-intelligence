CREATE TYPE "public"."x_account_binding_status" AS ENUM('STARTING', 'READY', 'CHECKING', 'CHECKED', 'CONFIRMING', 'COMPLETED', 'FAILED', 'CANCELLED', 'CLEANUP_FAILED');--> statement-breakpoint
CREATE TABLE "x_account_binding_session" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"sandbox_name" text NOT NULL,
	"status" "x_account_binding_status" DEFAULT 'STARTING' NOT NULL,
	"candidate_x_user_id" text,
	"candidate_username" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "x_account_binding_session_sandbox_name_unique" UNIQUE("sandbox_name"),
	CONSTRAINT "x_account_binding_session_candidate_required" CHECK ("x_account_binding_session"."status" <> 'CHECKED' OR ("x_account_binding_session"."candidate_x_user_id" IS NOT NULL AND "x_account_binding_session"."candidate_username" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "x_account_binding_session" ADD CONSTRAINT "x_account_binding_session_user_id_app_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."app_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "x_account_binding_session_user_status_idx" ON "x_account_binding_session" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "x_account_binding_session_active_user_unique_idx" ON "x_account_binding_session" USING btree ("user_id") WHERE "x_account_binding_session"."status" IN ('STARTING', 'READY', 'CHECKING', 'CHECKED', 'CONFIRMING');