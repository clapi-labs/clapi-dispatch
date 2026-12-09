ALTER TABLE "service_zone_versions" ADD COLUMN "opens_at" text;--> statement-breakpoint
ALTER TABLE "service_zone_versions" ADD COLUMN "closes_at" text;--> statement-breakpoint
ALTER TABLE "service_zones" ADD COLUMN "opens_at" text;--> statement-breakpoint
ALTER TABLE "service_zones" ADD COLUMN "closes_at" text;