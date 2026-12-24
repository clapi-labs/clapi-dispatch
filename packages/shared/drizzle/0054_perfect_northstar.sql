CREATE TABLE "address_point_changes" (
	"id" serial PRIMARY KEY NOT NULL,
	"address_id" integer NOT NULL,
	"old_location" jsonb,
	"old_source" text,
	"new_location" jsonb NOT NULL,
	"moved_m" real,
	"user_id" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "address_point_changes" ADD CONSTRAINT "address_point_changes_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "address_point_changes_address_idx" ON "address_point_changes" USING btree ("address_id");