CREATE TABLE "addresses" (
	"id" serial PRIMARY KEY NOT NULL,
	"municipality" text NOT NULL,
	"key" text NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"location" jsonb,
	"source" text,
	"located_at" timestamp with time zone,
	"place" text,
	"neighborhood" text,
	"unit" boolean DEFAULT false NOT NULL,
	"by_name" boolean DEFAULT false NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "address_id" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "addresses_municipality_key_idx" ON "addresses" USING btree ("municipality","key");--> statement-breakpoint
CREATE INDEX "addresses_located_at_idx" ON "addresses" USING btree ("located_at");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE set null ON UPDATE no action;