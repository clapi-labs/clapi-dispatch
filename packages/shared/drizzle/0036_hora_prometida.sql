ALTER TABLE "trips" ADD COLUMN "promised_pickup_min" integer;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "promised_pickup_at" timestamp with time zone;