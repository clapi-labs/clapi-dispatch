CREATE TABLE "courier_adjustments" (
	"id" serial PRIMARY KEY NOT NULL,
	"courier_id" integer NOT NULL,
	"week_start" date NOT NULL,
	"amount" integer NOT NULL,
	"reason" text NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "courier_week_payments" (
	"courier_id" integer NOT NULL,
	"week_start" date NOT NULL,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_by_user_id" integer,
	CONSTRAINT "courier_week_payments_courier_id_week_start_pk" PRIMARY KEY("courier_id","week_start")
);
--> statement-breakpoint
CREATE TABLE "trip_charge_adjustments" (
	"id" serial PRIMARY KEY NOT NULL,
	"trip_id" integer NOT NULL,
	"field" text NOT NULL,
	"before" integer NOT NULL,
	"after" integer NOT NULL,
	"reason" text NOT NULL,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "dues_waived_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "datafono_surcharge" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "courier_adjustments" ADD CONSTRAINT "courier_adjustments_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_adjustments" ADD CONSTRAINT "courier_adjustments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_week_payments" ADD CONSTRAINT "courier_week_payments_courier_id_couriers_id_fk" FOREIGN KEY ("courier_id") REFERENCES "public"."couriers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courier_week_payments" ADD CONSTRAINT "courier_week_payments_paid_by_user_id_users_id_fk" FOREIGN KEY ("paid_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_charge_adjustments" ADD CONSTRAINT "trip_charge_adjustments_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_charge_adjustments" ADD CONSTRAINT "trip_charge_adjustments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "courier_adjustments_week_idx" ON "courier_adjustments" USING btree ("week_start");--> statement-breakpoint
CREATE INDEX "trip_charge_adjustments_trip_idx" ON "trip_charge_adjustments" USING btree ("trip_id");