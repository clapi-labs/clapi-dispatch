CREATE TABLE "courier_app_links" (
	"id" serial PRIMARY KEY NOT NULL,
	"courier_id" integer NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "courier_app_accounts" ALTER COLUMN "password_hash" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "courier_app_links" ADD CONSTRAINT "courier_app_links_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "courier_app_links_token_idx" ON "courier_app_links" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "courier_app_links_courier_idx" ON "courier_app_links" USING btree ("courier_id");