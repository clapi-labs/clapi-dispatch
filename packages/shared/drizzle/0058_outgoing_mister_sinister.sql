ALTER TABLE "couriers" ADD COLUMN "equity_day" date;--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "equity_credit" real DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "couriers" ADD COLUMN "equity_joined_at" timestamp with time zone;