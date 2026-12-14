CREATE TABLE "engine_evaluation_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"trip_id" integer NOT NULL,
	"status" text NOT NULL,
	"reason" text,
	"courier_id" integer,
	"engine_version" text,
	"request" jsonb,
	"response" jsonb,
	"mode" text,
	"demand" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"archived_at" timestamp with time zone DEFAULT now() NOT NULL,
	"archived_because" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "engine_evaluation_history" ADD CONSTRAINT "engine_evaluation_history_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "engine_evaluation_history" ADD CONSTRAINT "engine_evaluation_history_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "engine_evaluation_history_trip_idx" ON "engine_evaluation_history" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "engine_evaluation_history_updated_idx" ON "engine_evaluation_history" USING btree ("updated_at");