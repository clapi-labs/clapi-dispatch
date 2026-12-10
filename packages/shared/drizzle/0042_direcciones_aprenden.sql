CREATE TABLE "address_observations" (
	"id" serial PRIMARY KEY NOT NULL,
	"address_id" integer NOT NULL,
	"trip_id" integer,
	"location" jsonb NOT NULL,
	"distance_m" real,
	"outcome" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "review" text;--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "review_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "invalid_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "delivery_stop" jsonb;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "delivery_stop_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "assignments" ADD COLUMN "delivery_stop_last" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "address_observations" ADD CONSTRAINT "address_observations_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "address_observations" ADD CONSTRAINT "address_observations_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "address_observations_address_idx" ON "address_observations" USING btree ("address_id");--> statement-breakpoint
CREATE INDEX "addresses_review_idx" ON "addresses" USING btree ("review");