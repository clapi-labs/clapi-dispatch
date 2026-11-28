ALTER TABLE "service_zone_versions" ADD COLUMN "only_units" boolean;--> statement-breakpoint
ALTER TABLE "service_zones" ADD COLUMN "only_units" boolean DEFAULT false NOT NULL;