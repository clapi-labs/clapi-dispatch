CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE TABLE "address_lookups" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"address_id" integer
);
--> statement-breakpoint
ALTER TABLE "addresses" ADD COLUMN "alias_of" integer;--> statement-breakpoint
ALTER TABLE "address_lookups" ADD CONSTRAINT "address_lookups_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "address_lookups_at_idx" ON "address_lookups" USING btree ("at");--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_alias_of_addresses_id_fk" FOREIGN KEY ("alias_of") REFERENCES "public"."addresses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "addresses_key_trgm_idx" ON "addresses" USING gin ("key" gin_trgm_ops);