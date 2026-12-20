CREATE TABLE "courier_push_subscriptions" (
	"id" serial PRIMARY KEY NOT NULL,
	"session_id" integer NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"origin" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "courier_push_subscriptions_endpoint_unique" UNIQUE("endpoint")
);
--> statement-breakpoint
ALTER TABLE "courier_push_subscriptions" ADD CONSTRAINT "courier_push_subscriptions_session_id_courier_app_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."courier_app_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "courier_push_subscriptions_session_idx" ON "courier_push_subscriptions" USING btree ("session_id");