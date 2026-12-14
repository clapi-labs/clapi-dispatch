ALTER TABLE "assignments" ADD COLUMN "notified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "route_sent_stops" jsonb;--> statement-breakpoint
-- Lo asignado antes de esto ya se le avisó al domiciliario.
UPDATE "assignments" SET "notified_at" = "assigned_at" WHERE "notified_at" IS NULL;
