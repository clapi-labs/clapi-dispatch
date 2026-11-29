CREATE TABLE "fare_rules" (
	"id" serial PRIMARY KEY NOT NULL,
	"restaurant_ids" jsonb NOT NULL,
	"zone_ids" jsonb NOT NULL,
	"price" integer NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "fare_rule_name" text;--> statement-breakpoint
ALTER TABLE "fare_rules" ADD CONSTRAINT "fare_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;