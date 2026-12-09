CREATE TABLE "demand_rejections" (
	"id" serial PRIMARY KEY NOT NULL,
	"conversation_id" integer,
	"restaurant_id" integer,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"arrival_min" real NOT NULL,
	"retry_min" integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE "demand_rejections" ADD CONSTRAINT "demand_rejections_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "demand_rejections" ADD CONSTRAINT "demand_rejections_restaurant_id_restaurants_id_fk" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "demand_rejections_at_idx" ON "demand_rejections" USING btree ("at");