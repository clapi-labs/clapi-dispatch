CREATE TABLE "usage_allocations" (
	"event_id" integer NOT NULL,
	"trip_id" integer NOT NULL,
	"share" double precision NOT NULL,
	"phase" text NOT NULL,
	CONSTRAINT "usage_allocations_event_id_trip_id_pk" PRIMARY KEY("event_id","trip_id")
);
--> statement-breakpoint
CREATE TABLE "usage_daily" (
	"day" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"conversation_id" integer,
	"restaurant_id" integer,
	"audience" text,
	"order_key" text,
	"ok" boolean DEFAULT true NOT NULL,
	"wa_message_id" text,
	"sender" text,
	"billable" boolean,
	"category" text,
	"delivered_at" timestamp with time zone,
	"model" text,
	"input_tokens" integer,
	"cached_tokens" integer,
	"output_tokens" integer,
	"images" integer,
	"called" boolean DEFAULT true NOT NULL,
	"fallback" text,
	"signal" text
);
--> statement-breakpoint
CREATE TABLE "usage_prices" (
	"id" serial PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"value" double precision NOT NULL,
	"effective_from" timestamp with time zone DEFAULT now() NOT NULL,
	"user_id" integer
);
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "usage_allocations" ADD CONSTRAINT "usage_allocations_event_id_usage_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."usage_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_prices" ADD CONSTRAINT "usage_prices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "usage_allocations_trip_idx" ON "usage_allocations" USING btree ("trip_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usage_events_wa_message_idx" ON "usage_events" USING btree ("wa_message_id");--> statement-breakpoint
CREATE INDEX "usage_events_at_idx" ON "usage_events" USING btree ("at");--> statement-breakpoint
CREATE INDEX "usage_events_order_key_idx" ON "usage_events" USING btree ("order_key");--> statement-breakpoint
CREATE INDEX "usage_events_conversation_idx" ON "usage_events" USING btree ("conversation_id","id");--> statement-breakpoint
CREATE INDEX "usage_prices_key_idx" ON "usage_prices" USING btree ("key","effective_from");