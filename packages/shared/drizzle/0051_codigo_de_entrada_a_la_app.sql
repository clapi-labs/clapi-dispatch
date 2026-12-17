ALTER TABLE "courier_app_links" ADD COLUMN "code_hash" text;--> statement-breakpoint
ALTER TABLE "courier_app_links" ADD COLUMN "code_attempts" integer DEFAULT 0 NOT NULL;